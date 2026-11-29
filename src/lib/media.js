import { useEffect, useState } from 'react';
import { mediaUrl } from './config.js';
import { getStoredMedia, hasStoredMedia, onMediaStored, putStoredMedia } from './localdb.js';
import { decryptToBlob, mediaKeyFor } from './e2ee/files.js';

// Photos, videos, voice notes, files and avatars are downloaded once and kept on the device
// (see localdb.js), so they can be viewed later without a connection.

/** Storage key for a file the user sent that hasn't been uploaded yet. */
export const pendingKey = (clientId) => `pending:${clientId}`;

const inMemory = (url) => url.startsWith('blob:') || url.startsWith('data:');
const downloadable = (url) => !!url && !inMemory(url) && !url.startsWith('pending:');

const inflight = new Map(); // url -> Promise<Blob | null>

// How far each download has got: url -> { loaded, total } (total 0 when the server doesn't say).
const progress = new Map();
const progressListeners = new Set();
let notifyQueued = false;
function setProgress(url, value) {
  if (value) progress.set(url, value);
  else progress.delete(url);
  if (notifyQueued) return;
  notifyQueued = true; // at most once a frame, however fast the chunks come
  (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16))(() => {
    notifyQueued = false;
    progressListeners.forEach((fn) => fn());
  });
}

/** Reads a response, reporting how much has arrived. */
async function readWithProgress(url, res) {
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body?.getReader) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  setProgress(url, { loaded, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    setProgress(url, { loaded, total });
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out.buffer;
}

/**
 * React hook: how far the download of `url` has got, as a fraction 0..1 (null when it isn't
 * downloading). `size` is used when the server doesn't give the length.
 */
export function useDownloadProgress(url, size) {
  const read = () => {
    const p = url && progress.get(url);
    if (!p) return null;
    const total = p.total || size || 0;
    return total ? Math.min(0.99, p.loaded / total) : 0;
  };
  const [value, setValue] = useState(read);
  useEffect(() => {
    const update = () => setValue(read());
    update();
    progressListeners.add(update);
    return () => progressListeners.delete(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, size]);
  return value;
}

/** Returns the stored copy, downloading and storing it first if needed (null if unavailable). */
export async function ensureMedia(url) {
  if (!url || inMemory(url)) return null;
  const stored = await getStoredMedia(url);
  if (stored || !downloadable(url)) return stored;
  if (inflight.has(url)) return inflight.get(url);
  const controller = new AbortController();
  controllers.set(url, controller);
  const job = (async () => {
    try {
      const res = await fetch(mediaUrl(url), { mode: 'cors', signal: controller.signal });
      if (!res.ok) return null;
      const data = await readWithProgress(url, res);
      // End-to-end encrypted attachment: decrypt it here (the stored copy is the decrypted one).
      const key = mediaKeyFor(url);
      const blob = key ? await decryptToBlob(data, key) : new Blob([data], { type: res.headers.get('Content-Type') || '' });
      await putStoredMedia(url, blob);
      return blob;
    } catch {
      return null; // offline or blocked; try again next time
    } finally {
      inflight.delete(url);
      controllers.delete(url);
      setProgress(url, null);
    }
  })();
  inflight.set(url, job);
  return job;
}

// Downloads the user stopped (the X on the circle): not started again by themselves this
// session; the download arrow shows instead, and tapping it downloads after all.
const controllers = new Map(); // url -> AbortController
const stopped = new Set();
const stoppedListeners = new Set();
export function cancelDownload(url) {
  stopped.add(url);
  controllers.get(url)?.abort();
  stoppedListeners.forEach((fn) => fn(url));
}

// Files already shown in this session, ready to show again at once: url -> { src, refs }.
// Kept while anything shows them; the oldest unused ones are let go beyond a limit (a video
// that's playing is never pulled from under it).
const shown = new Map();
const MAX_SHOWN = 150;
const shownUrl = (url) => (url && shown.get(url)?.src) || null;
function holdUrl(url, blob) {
  let entry = shown.get(url);
  if (!entry) {
    if (!blob) return null;
    entry = { src: URL.createObjectURL(blob), refs: 0 };
  }
  shown.delete(url); // (most recently used last)
  shown.set(url, entry);
  entry.refs++;
  if (shown.size > MAX_SHOWN) {
    for (const [u, e] of shown) {
      if (shown.size <= MAX_SHOWN) break;
      if (e.refs > 0) continue;
      URL.revokeObjectURL(e.src);
      shown.delete(u);
    }
  }
  return entry.src;
}
function releaseUrl(url) {
  const entry = shown.get(url);
  if (entry) entry.refs = Math.max(0, entry.refs - 1);
}

/** React hook: whether a file is saved on this device (so it opens offline). */
export function useIsStored(url) {
  const [stored, setStored] = useState(() => !!url && (inMemory(url) || shown.has(url)));
  useEffect(() => {
    if (!url || inMemory(url)) return undefined;
    let cancelled = false;
    hasStoredMedia(url).then((yes) => !cancelled && setStored(yes));
    const off = onMediaStored((u) => u === url && setStored(true));
    return () => {
      cancelled = true;
      off();
    };
  }, [url]);
  return stored;
}

// A video's first frame, saved as a small picture the first time the video is shown: the chat
// then shows that picture at once instead of opening and decoding every video each time.
const posterKey = (url) => `poster:${url}`;

/** React hook: { poster (src or null), checked (looked for it yet) } for a video's URL. */
export function useVideoPoster(url) {
  const key = url && !inMemory(url) ? posterKey(url) : null;
  const [state, setState] = useState(() => {
    const src = key && shownUrl(key);
    return { poster: src || null, checked: !key || !!src };
  });
  useEffect(() => {
    if (!key) {
      setState({ poster: null, checked: true });
      return undefined;
    }
    let cancelled = false;
    let held = false;
    const take = (blob) => {
      if (cancelled || held || !blob) return false;
      held = true;
      setState({ poster: holdUrl(key, blob), checked: true });
      return true;
    };
    if (shownUrl(key)) {
      held = true;
      setState({ poster: holdUrl(key), checked: true });
      return () => releaseUrl(key);
    }
    getStoredMedia(key).then((blob) => take(blob) || (!cancelled && setState((s) => ({ ...s, checked: true }))));
    const off = onMediaStored((u) => u === key && !held && getStoredMedia(key).then(take));
    return () => {
      cancelled = true;
      off();
      if (held) releaseUrl(key);
    };
  }, [key]);
  return state;
}

/** Saves the frame a <video> is showing as that video's poster (once; best effort). */
export async function capturePoster(url, video) {
  if (!url || inMemory(url) || url.startsWith('pending:') || !video?.videoWidth) return;
  try {
    const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (blob && blob.size > 1000) await putStoredMedia(posterKey(url), blob); // (not a blank frame)
  } catch {
    /* (a video from another site can't be copied: shown as a video then) */
  }
}

/** Store a file we already have (e.g. one this user just uploaded) under its final URL. */
export const rememberMedia = (url, blob) => (downloadable(url) && blob ? putStoredMedia(url, blob) : undefined);

// Background auto-download, a few at a time so it never hogs the connection.
const queue = [];
let running = 0;
const MAX_PARALLEL = 3;

export function prefetchMedia(urls) {
  for (const url of urls) if (downloadable(url) && !queue.includes(url)) queue.push(url);
  pump();
}

function pump() {
  while (running < MAX_PARALLEL && queue.length && navigator.onLine !== false) {
    const url = queue.shift();
    if (stopped.has(url)) continue;
    running++;
    ensureMedia(url).finally(() => {
      running--;
      pump();
    });
  }
}
if (typeof window !== 'undefined') window.addEventListener('online', pump);

/** Auto-download category of a message type: image | audio | video | file. */
export const mediaKind = (type) => (type === 'voice' || type === 'audio' ? 'audio' : type === 'image' || type === 'video' ? type : 'file');

/** Downloadable media in a list of messages (attachments + reply thumbnails) as { url, kind }. */
export const mediaItemsOf = (messages) =>
  messages
    .flatMap((m) => [
      m.media && !m.deletedForEveryone ? { url: m.media.url, kind: mediaKind(m.type) } : null,
      m.replyTo?.mediaUrl ? { url: m.replyTo.mediaUrl, kind: 'image' } : null,
    ])
    .filter((item) => item && downloadable(item.url));

/**
 * React hook: the best src for a media URL.
 *  - Stored on the device → that copy (works offline).
 *  - Not stored, auto-download allowed → stream from the network and keep a copy.
 *  - Not stored, auto-download not allowed → nothing yet; `needsDownload` is true and
 *    `download()` fetches it when the user taps (like WhatsApp's download button).
 * Returns { src, missing, needsDownload, fetching, downloading, download }; missing = not on
 * the device and we're offline; fetching = being downloaded by itself (auto-download).
 */
export function useMediaSrc(url, { auto: autoRule = true } = {}) {
  // Shown before: ready at once (a chat opened again shows its photos straight away).
  const [state, setState] = useState(() => ({ src: url && inMemory(url) ? url : shownUrl(url), missing: false, needsDownload: false }));
  const [downloading, setDownloading] = useState(false);
  const [version, setVersion] = useState(0); // bumped after a manual download / a stopped one
  const auto = autoRule && !stopped.has(url);

  useEffect(() => {
    const off = (u) => u === url && setVersion((v) => v + 1);
    stoppedListeners.add(off);
    return () => stoppedListeners.delete(off);
  }, [url]);

  useEffect(() => {
    if (!url || inMemory(url)) {
      setState({ src: url || null, missing: false, needsDownload: false });
      return undefined;
    }
    let cancelled = false;
    let held = null;
    const show = (blob) => {
      held = holdUrl(url, blob);
      setState({ src: held, missing: false, needsDownload: false });
    };
    const cached = shownUrl(url);
    if (cached) {
      held = holdUrl(url);
      setState({ src: cached, missing: false, needsDownload: false });
      return () => releaseUrl(url);
    }
    getStoredMedia(url).then((blob) => {
      if (cancelled) return;
      if (blob) {
        show(blob);
      } else if (!downloadable(url) || navigator.onLine === false) {
        setState({ src: null, missing: true, needsDownload: false });
      } else if (!auto) {
        setState({ src: null, missing: false, needsDownload: true });
      } else if (mediaKeyFor(url)) {
        // Encrypted: it has to be downloaded and decrypted before it can be shown.
        setState({ src: null, missing: false, needsDownload: false, fetching: true });
        ensureMedia(url).then((b) => {
          if (cancelled) return;
          if (b) show(b);
          // (failed: the download arrow, to try again)
          else setState({ src: null, missing: navigator.onLine === false, needsDownload: navigator.onLine !== false });
        });
      } else {
        setState({ src: mediaUrl(url), missing: false, needsDownload: false });
        ensureMedia(url); // keep a copy for offline use
      }
    });
    return () => {
      cancelled = true;
      if (held) releaseUrl(url);
    };
  }, [url, auto, version]);

  async function download() {
    stopped.delete(url);
    setDownloading(true);
    const blob = await ensureMedia(url);
    setDownloading(false);
    if (blob) setVersion((v) => v + 1);
    return !!blob;
  }

  return { ...state, downloading, download };
}
