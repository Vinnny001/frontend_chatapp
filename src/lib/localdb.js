import { deleteDB, openDB } from 'idb';

// On-device store (IndexedDB) for offline use:
//  - messages: every confirmed message the app has seen, indexed by chat + time, so chats
//    can be opened and scrolled back through without a connection.
//  - media: downloaded photos, videos, voice notes, files and avatars, keyed by their URL.
// One database per signed-in user; it is deleted on sign-out.

const MEDIA_BUDGET_BYTES = 1024 * 1024 * 1024; // least recently viewed media is evicted beyond 1 GB
const dbName = (userId) => `chatapp-${userId}`;

let dbPromise = null;
let openFor = null;

export function openLocalDb(userId) {
  if (!userId || openFor === userId) return;
  openFor = userId;
  dbPromise = openDB(dbName(userId), 2, {
    async upgrade(db, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        const messages = db.createObjectStore('messages', { keyPath: 'id' });
        messages.createIndex('byConv', ['conversationId', 'createdAt']);
        const media = db.createObjectStore('media', { keyPath: 'url' });
        media.createIndex('byUsed', 'usedAt');
      }
      if (oldVersion < 2) {
        // Size and last-viewed time of each saved file, kept apart from the file itself: noting
        // that a photo was viewed no longer rewrites the photo (slow for videos, and it held up
        // every other file being read when a chat opened).
        const meta = db.createObjectStore('mediaMeta', { keyPath: 'url' });
        meta.createIndex('byUsed', 'usedAt');
        if (oldVersion >= 1) {
          for (let c = await tx.objectStore('media').openCursor(); c; c = await c.continue()) {
            meta.put({ url: c.value.url, size: c.value.size || 0, usedAt: c.value.usedAt || 0 });
          }
        }
      }
    },
  }).catch((err) => {
    console.warn('Offline storage unavailable', err);
    return null;
  });
  // Ask the browser/WebView not to clear our data under storage pressure.
  navigator.storage?.persist?.().catch(() => {});
}

export async function closeLocalDb(userId, { erase = false } = {}) {
  const db = await dbPromise;
  db?.close();
  dbPromise = null;
  openFor = null;
  if (erase && userId) await deleteDB(dbName(userId)).catch(() => {});
}

/** Erases a user's saved chats and media (kept from an earlier sign-in) without opening them. */
export const eraseLocalDb = (userId) => (userId ? deleteDB(dbName(userId)).catch(() => {}) : Promise.resolve());

const db = () => dbPromise ?? Promise.resolve(null);

// ------------------------------------------------------------------ messages

// Only confirmed messages are stored here; unsent ones live in the localStorage outbox cache.
const storable = (m) => m?.id && !m.pending;
const clean = ({ progress, error, status, remoteMedia, ...m }) => m;

// What an encrypted message says, once decrypted here (never replaced by a copy not decrypted yet).
const CONTENT = ['text', 'type', 'media', 'poll', 'viewOnce', 'forwarded', 'statusRef', 'quoteRef', 'contact', 'contacts', 'e2eeState', 'e2eeFp'];
const unread = (m) => !!m.e2ee?.ciphertext && m.e2eeState !== 'ok';

export async function saveMessages(list) {
  const d = await db();
  const rows = list.filter(storable);
  if (!d || !rows.length) return;
  const tx = d.transaction('messages', 'readwrite');
  for (const m of rows) {
    if (!unread(m)) {
      tx.store.put(clean(m));
      continue;
    }
    // Not decrypted (yet) in this copy: keep what the saved copy of the same version says.
    tx.store.get(m.id).then((saved) => {
      const keep = saved && saved.e2eeState === 'ok' && saved.e2ee?.ciphertext === m.e2ee.ciphertext;
      const content = keep ? Object.fromEntries(CONTENT.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k]])) : {};
      if (keep && saved.poll) content.poll = { ...saved.poll, votes: m.poll?.votes || saved.poll.votes };
      return tx.store.put(clean({ ...m, ...content }));
    });
  }
  await tx.done.catch(() => {});
}

export async function patchStoredMessage(patch) {
  const d = await db();
  if (!d || !patch?.id) return;
  const tx = d.transaction('messages', 'readwrite');
  const cur = await tx.store.get(patch.id);
  if (cur) await tx.store.put({ ...cur, ...patch });
  await tx.done.catch(() => {});
}

export async function deleteStoredMessage(id) {
  const d = await db();
  if (d && id) await d.delete('messages', id).catch(() => {});
}

export async function deleteStoredConversation(conversationId) {
  const d = await db();
  if (!d) return;
  const tx = d.transaction('messages', 'readwrite');
  const range = IDBKeyRange.bound([conversationId, ''], [conversationId, '￿']);
  for (let c = await tx.store.index('byConv').openCursor(range); c; c = await c.continue()) c.delete();
  await tx.done.catch(() => {});
}

/** Newest `limit` messages of a chat (oldest first), optionally only those before `beforeIso`. */
export async function readMessages(conversationId, { before, limit = 40 } = {}) {
  const d = await db();
  if (!d) return [];
  const upper = before ? [conversationId, before] : [conversationId, '￿'];
  const range = IDBKeyRange.bound([conversationId, ''], upper, false, !!before);
  const out = [];
  let cursor = await d.transaction('messages').store.index('byConv').openCursor(range, 'prev');
  while (cursor && out.length < limit) {
    out.push(cursor.value);
    cursor = await cursor.continue();
  }
  return out.reverse();
}

/** Time of the oldest message of a chat saved on the device, or null. */
export async function oldestStoredAt(conversationId) {
  const d = await db();
  if (!d) return null;
  const range = IDBKeyRange.bound([conversationId, ''], [conversationId, '￿']);
  const cursor = await d.transaction('messages').store.index('byConv').openCursor(range, 'next');
  return cursor?.value.createdAt || null;
}

/** Every message of a chat saved on the device (oldest first), optionally within [from, to]. */
export async function allStoredMessages(conversationId, { from = '', to = '￿' } = {}) {
  const d = await db();
  if (!d) return [];
  const range = IDBKeyRange.bound([conversationId, from], [conversationId, to]);
  return d.transaction('messages').store.index('byConv').getAll(range);
}

// ------------------------------------------------------------------ media

// When each file was last noted as viewed in this session (noted at most every few hours).
const notedUse = new Map();
const NOTE_EVERY_MS = 6 * 3600 * 1000;

/** Notes that a saved file was viewed (for which ones go first when space runs out). Cheap. */
function noteUsed(d, url, size) {
  const now = Date.now();
  if (now - (notedUse.get(url) || 0) < NOTE_EVERY_MS) return;
  notedUse.set(url, now);
  d.get('mediaMeta', url)
    .then((m) => d.put('mediaMeta', { url, size: m?.size ?? size ?? 0, usedAt: now }))
    .catch(() => {});
}

export async function getStoredMedia(url) {
  const d = await db();
  if (!d || !url) return null;
  const rec = await d.get('media', url).catch(() => null);
  if (!rec) return null;
  noteUsed(d, url, rec.size);
  return rec.blob;
}

export async function hasStoredMedia(url) {
  const d = await db();
  return !!(d && url && (await d.getKey('media', url).catch(() => null)));
}

export async function deleteStoredMedia(url) {
  const d = await db();
  if (!d || !url) return;
  await d.delete('media', url).catch(() => {});
  await d.delete('mediaMeta', url).catch(() => {});
  notedUse.delete(url);
  if (!url.startsWith('poster:')) {
    // (a video's saved first frame goes with it)
    await d.delete('media', `poster:${url}`).catch(() => {});
    await d.delete('mediaMeta', `poster:${url}`).catch(() => {});
  }
}

// Told when a file is saved on the device (a document shows as downloaded at once).
const storedListeners = new Set();
export function onMediaStored(fn) {
  storedListeners.add(fn);
  return () => storedListeners.delete(fn);
}

export async function putStoredMedia(url, blob) {
  const d = await db();
  if (!d || !url || !blob) return;
  const now = Date.now();
  await d.put('media', { url, blob, size: blob.size, usedAt: now }).catch(() => {});
  await d.put('mediaMeta', { url, size: blob.size, usedAt: now }).catch(() => {});
  notedUse.set(url, now);
  for (const fn of storedListeners) fn(url);
  scheduleEviction();
}

/** Bytes used by downloaded media (files still waiting to be sent aren't counted). */
export async function mediaUsage() {
  const d = await db();
  if (!d) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  for (let c = await d.transaction('mediaMeta').store.openCursor(); c; c = await c.continue()) {
    if (String(c.key).startsWith('pending:')) continue;
    bytes += c.value.size || 0;
    files += 1;
  }
  return { bytes, files };
}

/** Frees space: removes downloaded media, but never files that are still waiting to be sent. */
export async function clearDownloadedMedia() {
  const d = await db();
  if (!d) return;
  const tx = d.transaction(['media', 'mediaMeta'], 'readwrite');
  for (const store of ['media', 'mediaMeta']) {
    for (let c = await tx.objectStore(store).openCursor(); c; c = await c.continue()) {
      if (!String(c.key).startsWith('pending:')) c.delete();
    }
  }
  await tx.done.catch(() => {});
  notedUse.clear();
}

// Space check: a little after files are saved (one run for a burst of downloads), using only
// the small size/last-viewed records, never the files themselves.
let evictTimer = null;
function scheduleEviction() {
  clearTimeout(evictTimer);
  evictTimer = setTimeout(evictMedia, 5000);
}

let evicting = false;
async function evictMedia() {
  if (evicting) return;
  evicting = true;
  try {
    const d = await db();
    if (!d) return;
    const tx = d.transaction(['media', 'mediaMeta'], 'readwrite');
    const index = tx.objectStore('mediaMeta').index('byUsed');
    let total = 0;
    for (let c = await index.openCursor(); c; c = await c.continue()) total += c.value.size || 0;
    // Oldest-viewed first (files waiting to be sent are never removed).
    for (let c = await index.openCursor(); c && total > MEDIA_BUDGET_BYTES; c = await c.continue()) {
      if (String(c.primaryKey).startsWith('pending:')) continue;
      total -= c.value.size || 0;
      tx.objectStore('media').delete(c.primaryKey);
      c.delete();
    }
    await tx.done;
  } catch {
    /* best effort */
  } finally {
    evicting = false;
  }
}
