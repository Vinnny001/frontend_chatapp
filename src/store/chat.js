import { create } from 'zustand';
import { api, uploadFile } from '../lib/api.js';
import { emitAck, emitVolatile, getSocket } from '../lib/socket.js';
import { cancelBackground, queueInBackground, queueRequestInBackground, sendPayload, takeDeliveredInBackground } from '../lib/outbox.js';
import { uid } from '../lib/format.js';
import {
  deleteStoredConversation,
  deleteStoredMedia,
  deleteStoredMessage,
  getStoredMedia,
  patchStoredMessage,
  putStoredMedia,
  readMessages,
  oldestStoredAt,
  saveMessages,
} from '../lib/localdb.js';
import { ensureMedia, mediaItemsOf, pendingKey, prefetchMedia, rememberMedia } from '../lib/media.js';
import { makeThumb } from '../lib/thumbs.js';
import { connectionKind } from '../lib/network.js';
import { storage } from '../lib/storage.js';
import { playIncoming, playSent, showNotification } from '../lib/notify.js';
import { plainMentions } from '../lib/mentions.js';
import { cardsOf, cardsSummary } from '../lib/contactCard.js';
import * as e2ee from '../lib/e2ee/index.js';
import { encryptFile, registerMediaKey, decryptToBlob } from '../lib/e2ee/files.js';
import { mediaUrl } from '../lib/config.js';
import { clearChatNotifications, setNativeNames, takeReceivedMessages } from '../lib/native.js';
import { useContactMatches } from '../lib/contacts.js';
import { displayName, knownPhone, savedNames, usePeople } from './people.js';
import { useAuth } from './auth.js';
import { useCall } from './call.js';
import { chatKeptOffline, toast, useUI } from './ui.js';

const meId = () => useAuth.getState().user?.id;
const ts = (v) => (v ? Date.parse(v) : 0);
const maxIso = (a, b) => (ts(a) >= ts(b) ? a : b);
const emptyThread = () => ({ items: [], hasMore: true, loaded: false, loading: false });
const keyOf = (m) => m.clientId || m.id;

// Files for optimistic media messages, kept outside state so a failed upload can be retried.
const pendingFiles = new Map();
const voteSeq = new Map(); // poll message id -> latest vote request number
const typingTimers = new Map();
// clientIds currently being sent, so a retry never runs twice in parallel.
const inFlight = new Set();
// Per chat: messages are encrypted and sent one at a time, in the order they were written (when
// the first ones wait for the chat's encryption to be set up, the rest can't overtake them).
const sendChains = new Map();
function inOrder(convId, fn) {
  const run = (sendChains.get(convId) || Promise.resolve()).then(fn, fn);
  sendChains.set(convId, run.catch(() => {}));
  return run;
}

const cancelledUploads = new Set(); // clientIds deleted while their file was uploading
const thumbJobs = new Map(); // clientId -> Promise of its little preview (photos, videos)

/** Uploads run a few at a time (more would only slow each one down on a phone connection). */
const MAX_UPLOADS = 3;
let uploadsRunning = 0;
const uploadWaiters = [];
async function uploadSlot(fn) {
  if (uploadsRunning >= MAX_UPLOADS) await new Promise((r) => uploadWaiters.push(r));
  uploadsRunning++;
  try {
    return await fn();
  } finally {
    uploadsRunning--;
    uploadWaiters.shift()?.();
  }
}

const isOnline = () => !!getSocket()?.connected;
const authToken = () => useAuth.getState().token;
// Errors that mean "no connection" (keep queued) rather than "server refused" (show failed).
const isNetworkError = (e) => e?.status === 0 || /respond|connect|network|fetch/i.test(e?.message || '');

const PAGE = 40;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let syncRun = 0; // a newer background sync replaces an older one
let backupTimer = null;

// Per chat: up to which message time this device has the complete history (background sync).
const syncedKey = () => `chat.synced.${meId()}`;
const syncedUpTo = () => storage.get(syncedKey()) || {};
const markSynced = (convId, at) => storage.set(syncedKey(), { ...syncedUpTo(), [convId]: at });
// Per chat ('Keep chats offline'): true once its whole history is on the device, else how far
// back the download has got (it carries on from there).
const historyKey = () => `chat.history.${meId()}`;
const historyDone = () => storage.get(historyKey()) || {};
const markHistory = (convId, value) => storage.set(historyKey(), { ...historyDone(), [convId]: value });
// Scheduled messages: their text, kept on this device by clientId (the server only has ciphertext).
const scheduledTextKey = () => `chat.scheduledText.${meId()}`;
const scheduledTexts = () => storage.get(scheduledTextKey()) || {};
const withText = (x) => ({ ...x, text: scheduledTexts()[x.clientId] ?? null });
const sortScheduled = (list) => [...list].sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
/** Scheduled messages waiting at once in one chat (the server has the same limit). */
export const SCHEDULE_PER_CHAT = 3;
export const scheduleLimitText = `You can have up to ${SCHEDULE_PER_CHAT} scheduled messages in a chat. Delete one or wait for it to be sent.`;
// Scheduled while offline, not on the server yet: [{ convId, clientId, body }].
const scheduledQueueKey = () => `chat.scheduledQueue.${meId()}`;
const scheduledQueue = () => storage.get(scheduledQueueKey()) || [];
const queuedItem = (q) =>
  withText({ id: `local:${q.clientId}`, conversationId: q.convId, clientId: q.clientId, sendAt: q.body.sendAt, state: 'waiting', local: true, editedAt: q.body.edited ? q.body.sendAt : null });

/** The not-yet-uploaded file of a queued message: in memory, or saved on the device. */
const fileFor = (clientId) => async () => pendingFiles.get(clientId) || getStoredMedia(pendingKey(clientId));

/**
 * Keep messages on the device and download their media for offline viewing, following the
 * user's auto-download rules for the current connection (mobile data / Wi-Fi).
 */
function keepOffline(messages) {
  saveMessages(messages.map(e2ee.reveal));
  const allowed = new Set(useUI.getState().autoDownloadRules[connectionKind()] || []);
  prefetchMedia(mediaItemsOf(messages).filter((item) => allowed.has(item.kind)).map((item) => item.url));
}

// What an encrypted message says, once this device has read it (kept when the server's copy,
// still unread here, arrives: e.g. right after the app opens, before its keys are loaded).
const CONTENT = ['text', 'type', 'media', 'viewOnce', 'forwarded', 'statusRef', 'quoteRef', 'contact', 'contacts', 'e2eeState', 'e2eeFp'];
const sameVersion = (a, b) => !!a?.e2ee?.ciphertext && a.e2ee.ciphertext === b?.e2ee?.ciphertext;

/** Merges message lists by clientId/id. Confirmed messages replace their pending copies. */
function mergeItems(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const raw of list) {
      let m = e2ee.reveal(raw); // encrypted messages: the text this device decrypted
      // (The server only marks a file still on its way; once it has arrived the mark is just
      // absent, which must clear an earlier "on its way" copy instead of keeping it.)
      if (!m.pending && !m.needsUpload && !m.uploading && m.uploading !== false) m = { ...m, uploading: false };
      const key = keyOf(m);
      const prev = byKey.get(key);
      if (prev?.e2eeState === 'ok' && m.e2eeState && m.e2eeState !== 'ok' && sameVersion(prev, m)) {
        // Read here before: keep showing it (the server's copy brings reactions, receipts...).
        m = { ...m, ...Object.fromEntries(CONTENT.filter((k) => prev[k] !== undefined).map((k) => [k, prev[k]])) };
        if (prev.poll) m.poll = { ...prev.poll, votes: raw.poll?.votes || prev.poll.votes };
      }
      // My file still uploading here, and the server's copy of its place-holder: keep showing my
      // copy (preview, progress) in the place the server gave it.
      if (prev?.needsUpload && m.uploading && !m.pending) {
        byKey.set(key, { ...prev, id: m.id, createdAt: m.createdAt, pending: false, uploading: true, reservedId: m.id });
        continue;
      }
      if (prev && !prev.pending && m.pending) continue;
      byKey.set(key, prev && !(prev.pending && !m.pending) ? { ...prev, ...m, partial: m.partial } : m);
    }
  }
  // A preview picked up from a push (no clientId) is the same message as the server's copy.
  const full = new Set([...byKey.values()].filter((m) => !m.partial).map((m) => m.id));
  for (const [key, m] of byKey) if (m.partial && full.has(m.id)) byKey.delete(key);
  return [...byKey.values()].sort((a, b) => {
    if (!!a.pending !== !!b.pending) return a.pending ? 1 : -1;
    return ts(a.createdAt) - ts(b.createdAt);
  });
}

export function replyPreview(m) {
  return {
    id: m.id,
    sender: m.sender,
    type: m.type,
    text: (m.text || '').slice(0, 200),
    mediaName: m.media?.name,
    mediaUrl: m.type === 'image' ? m.media?.url : undefined,
    deletedForEveryone: !!m.deletedForEveryone,
  };
}

/**
 * Participants as I see them: `name` is the name shown to me (address book, saved contact,
 * @username or number; the server never sends other people's registered names) and
 * `phone` includes numbers I know from my address book.
 */
function present(conv, before) {
  if (!conv?.participants) return conv;
  let last = conv.lastMessage && e2ee.reveal(conv.lastMessage);
  // (Its preview read here before: kept until this device's keys are loaded.)
  const prev = before?.lastMessage;
  if (last && prev?.e2eeState === 'ok' && last.e2eeState !== 'ok' && sameVersion(prev, last)) {
    last = { ...last, ...Object.fromEntries(CONTENT.filter((k) => prev[k] !== undefined).map((k) => [k, prev[k]])) };
  }
  return {
    ...conv,
    participants: conv.participants.map((p) => ({ ...p, name: displayName(p), phone: knownPhone(p) || undefined })),
    ...(last && { lastMessage: last }),
  };
}

/** My chat with myself ("Message yourself"): a direct chat where I'm the only member. */
export const isSelfChat = (conv, me = meId()) =>
  conv?.type === 'direct' && conv.participants.length > 0 && conv.participants.every((p) => p.id === me);

/** The photo shown for a chat: the group's, mine for my own chat, else the other person's. */
export function chatAvatarUrl(conv, me = meId()) {
  if (!conv) return null;
  if (conv.type === 'group') return conv.avatarUrl;
  if (isSelfChat(conv, me)) return useAuth.getState().user?.avatarUrl ?? null;
  return peerOf(conv, me)?.avatarUrl ?? null;
}

export function conversationTitle(conv, me) {
  if (!conv) return '';
  if (conv.type === 'group') return conv.name || 'Group';
  if (isSelfChat(conv, me)) return `${useAuth.getState().user?.name || 'Me'} (You)`;
  return peerOf(conv, me)?.name || 'Unknown';
}

/** Groups I'm in that `userId` is in too (newest activity first). */
export function groupsInCommon(conversations, userId) {
  if (!userId) return [];
  return Object.values(conversations)
    .filter((c) => c.type === 'group' && c.participants.some((p) => p.id === userId))
    .sort((a, b) => Date.parse(b.lastMessageAt || 0) - Date.parse(a.lastMessageAt || 0));
}

export function peerOf(conv, me) {
  return conv?.type === 'direct' ? conv.participants.find((p) => p.id !== me) || null : null;
}

export function canSendIn(conv, me) {
  if (conv.type !== 'group' || !conv.onlyAdminsCanSend) return true;
  return conv.participants.find((p) => p.id === me)?.role === 'admin';
}

// While we're offline our presence info is stale, so nobody is shown as online.
export const presenceSelector = (userId) => (s) =>
  userId && s.connection === 'online' ? s.presence[userId] ?? null : null;
export const isOnlineSelector = (userId) => (s) => !!presenceSelector(userId)(s)?.online;

/** sent → delivered → read, derived from every other member's receipt watermark. */
export function messageStatus(msg, conv, me) {
  // (needsUpload: its place is in the chat, its file still uploading: not sent yet)
  if (msg.pending || msg.needsUpload) return msg.status === 'failed' ? 'failed' : 'pending';
  if (msg.sender !== me || !conv) return null;
  // Encrypted while someone had no device: it hasn't reached them, whatever their receipts say.
  if (msg.e2eePending) return 'sent';
  const others = conv.participants.filter((p) => p.id !== me);
  if (!others.length) return 'read'; // my own chat: nobody else to wait for
  const t = ts(msg.createdAt);
  if (others.every((p) => ts(p.lastReadAt) >= t)) return 'read';
  if (others.every((p) => ts(p.lastDeliveredAt) >= t)) return 'delivered';
  return 'sent';
}

/**
 * The end-to-end encrypted content of a message about to be sent: its kind, text or caption,
 * attachment (with the file's key), poll, view-once and forwarded flags. View-once keeps its
 * file address out of here: the server hands it out once.
 */
function contentForEncryption(m) {
  const media = m.remoteMedia || m.media;
  const keep = media && {
    ...(!m.viewOnce && { url: media.url }),
    ...Object.fromEntries(['key', 'iv', 'name', 'size', 'mime', 'duration', 'width', 'height'].filter((k) => media[k] != null).map((k) => [k, media[k]])),
    ...(!m.viewOnce && typeof media.thumb === 'string' && media.thumb.startsWith('data:image/') && media.thumb.length < 6000 && { thumb: media.thumb }),
  };
  return {
    type: m.type,
    text: m.text || '',
    ...(keep && { media: keep }),
    ...(m.poll && { poll: { question: m.poll.question, options: m.poll.options.map((o) => o.text), multiple: !!m.poll.multiple } }),
    ...(m.viewOnce && { viewOnce: true }),
    ...(m.forwarded && { forwarded: true }),
    ...(m.statusRef && { statusRef: m.statusRef }),
    ...(m.quoteRef && { quoteRef: m.quoteRef }),
    ...(m.contact && { contact: m.contact }), // a shared contact (first version: one per message)
    ...(m.contacts && { contacts: m.contacts }), // shared contacts (one or more in one card)
  };
}

/**
 * A scheduled message's text, encrypted now on this device (offline too, with this device's
 * keys) → what the server stores and sends later. Its text is kept here to show it.
 */
async function encryptScheduled(convId, clientId, text, replyToId, at) {
  if (!e2ee.enabled()) throw new Error('Encryption isn’t running on this device, so nothing can be scheduled.');
  const payload = contentForEncryption({ type: 'text', text });
  const out = await e2ee.encryptMessage(convId, payload, { offline: !isOnline() });
  if (!out) throw new Error('Couldn’t encrypt this message. Try again.');
  e2ee.rememberSent(`c:${clientId}`, payload, out.ciphertext, { conv: convId, sender: meId(), at }, out.missing);
  storage.set(scheduledTextKey(), { ...scheduledTexts(), [clientId]: text });
  return sendPayload({ clientId, e2eeOut: { ...out, payload }, replyTo: replyToId ? { id: replyToId } : null });
}

export const useChat = create((set, get) => {
  const patchConversation = (id, patch) =>
    set((s) => {
      const c = s.conversations[id];
      if (!c) return {};
      const next = typeof patch === 'function' ? patch(c) : patch;
      return { conversations: { ...s.conversations, [id]: { ...c, ...next } } };
    });

  const patchThread = (convId, fn) =>
    set((s) => {
      const cur = s.threads[convId] || emptyThread();
      return { threads: { ...s.threads, [convId]: { ...cur, ...fn(cur) } } };
    });

  const addItems = (convId, items) =>
    patchThread(convId, (t) => ({ items: mergeItems(t.items, items) }));

  const patchItem = (convId, key, patch) =>
    patchThread(convId, (t) => ({
      items: t.items.map((m) => (keyOf(m) === key || m.id === key ? { ...m, ...patch } : m)),
    }));

  /**
   * Sends a photo/video/file in two steps:
   *  1. Its place in the chat: a small encrypted message saying what's coming (its name, size,
   *     caption), sent in order with the rest of the chat, so it takes milliseconds and what's
   *     sent after it (text, smaller files) never waits for it, and never overtakes it.
   *  2. Its file, uploaded alongside the others (a few at a time); then the message is filled
   *     in where it is (message:complete), for everyone.
   * A retry after a failure or an app restart picks up where it stopped (the place is kept;
   * sending it again with the same clientId gets the same message back).
   */
  const sendInPlace = async (convId, clientId, current) => {
    // 1) the place
    if (!current().reservedId) {
      const placed = await inOrder(convId, async () => {
        // (its little preview, if it's ready in a moment; never held up long for it)
        const job = thumbJobs.get(clientId);
        if (job) await Promise.race([job, sleep(1000)]);
        thumbJobs.delete(clientId);
        const m = current();
        const { url, key, iv, ...meta } = m.media || {}; // (no file address or key yet)
        const payload = contentForEncryption({ ...m, media: meta, remoteMedia: null });
        const out = await e2ee.encryptMessage(convId, payload);
        if (!out) throw new Error('Couldn’t encrypt this message. Try again.');
        const body = sendPayload({ clientId, e2eeOut: { ...out, payload }, replyTo: m.replyTo, forwarded: m.forwarded });
        const ack = await emitAck('message:send', { conversationId: convId, ...body, uploading: true }, 20000);
        return { message: ack.message, payload, out };
      });
      const { message } = placed;
      e2ee.rememberSent(message.id, placed.payload, placed.out.ciphertext, { conv: convId, sender: meId(), at: message.createdAt }, placed.out.missing);
      patchItem(convId, clientId, { id: message.id, reservedId: message.id, createdAt: message.createdAt, pending: false, uploading: true, placed: message });
      patchConversation(convId, (c) => (c.lastMessage?.clientId === clientId ? { lastMessageAt: message.createdAt } : {}));
      cancelBackground(clientId);
      if (useUI.getState().sounds) playSent();
    }
    const reservedId = current().reservedId;

    // 2) the file (alongside the others)
    if (!current().remoteMedia) {
      await uploadSlot(async () => {
        const file = pendingFiles.get(clientId) || (await getStoredMedia(pendingKey(clientId)));
        if (!file) throw new Error('File is no longer available');
        const sealed = await encryptFile(file);
        const m = current();
        const fileKey = { key: sealed.key, iv: sealed.iv, name: m.media?.name || file.name, size: file.size, mime: file.type || m.media?.mime };
        const uploaded = await uploadFile(sealed.blob, { name: 'encrypted', onProgress: (progress) => patchItem(convId, clientId, { progress }) });
        const { width, height, thumb } = m.media || {};
        const remoteMedia = { ...uploaded, duration: m.media?.duration, width, height, thumb, ...fileKey };
        await rememberMedia(uploaded.url, file); // our copy under its real address: never downloaded again
        registerMediaKey(remoteMedia);
        patchItem(convId, clientId, { remoteMedia });
      });
    }

    // 3) fill in the message where it is (unless it was cancelled meanwhile)
    if (cancelledUploads.has(clientId)) return;
    const m = current();
    const payload = contentForEncryption(m); // (with the uploaded file's address and key)
    const out = await e2ee.encryptMessage(convId, payload);
    if (!out) throw new Error('Couldn’t encrypt this message. Try again.');
    // (Known here before the server tells this device about it, so it's never "decrypted" here.)
    e2ee.rememberSent(reservedId, payload, out.ciphertext, { conv: convId, sender: meId(), at: m.createdAt }, out.missing);
    await emitAck('message:complete', { messageId: reservedId, e2ee: { ciphertext: out.ciphertext, epoch: out.epoch } }, 20000);
    pendingFiles.delete(clientId);
    deleteStoredMedia(pendingKey(clientId));
    const base = m.placed || { id: reservedId, conversationId: convId, sender: meId(), clientId, type: 'text', createdAt: m.createdAt, reactions: [] };
    const done = e2ee.reveal({ ...base, uploading: undefined, e2ee: { ciphertext: out.ciphertext, epoch: out.epoch, device: base.e2ee?.device } });
    patchItem(convId, clientId, { ...done, needsUpload: false, uploading: false, progress: undefined, status: undefined, placed: undefined, e2eeOut: undefined });
    saveMessages([done]);
    patchConversation(convId, (c) => (c.lastMessage?.clientId === clientId || c.lastMessage?.id === reservedId ? { lastMessage: done } : {}));
  };

  /** Encrypts a pending message once (kept on it, so a retry sends the same ciphertext). */
  const encryptOut = async (m, { offline = false } = {}) => {
    const payload = contentForEncryption(m);
    const out = await e2ee.encryptMessage(m.conversationId, payload, { offline });
    if (!out) return null;
    const media = m.remoteMedia || m.media;
    const e2eeOut = {
      ...out,
      payload,
      ...(m.viewOnce && media?.url && { viewOnceUrl: media.url }),
      ...(m.poll && { pollMeta: { count: m.poll.options.length, multiple: !!m.poll.multiple } }),
    };
    e2ee.rememberSent(`c:${m.clientId}`, payload, out.ciphertext, { conv: m.conversationId, sender: meId(), at: m.createdAt }, out.missing);
    patchItem(m.conversationId, m.clientId, { e2eeOut });
    return e2eeOut;
  };

  const isViewing = (convId) =>
    get().activeId === convId && document.visibilityState === 'visible' && get().threads[convId]?.loaded;

  return {
    conversations: {},
    loaded: false,
    activeId: null,
    threads: {},
    typing: {}, // convId -> { userId: 'typing' | 'recording' }
    presence: {}, // userId -> { online, lastSeen }
    composer: {}, // convId -> { replyTo, editing }
    highlight: null, // { convId, id, at } message to scroll to
    unreadMarker: null, // { convId, from, count } the "unread messages" line of the open chat
    connection: 'connecting',
    scheduled: {}, // convId -> my scheduled messages [{ id, sendAt, clientId, text, state, error }]

    reset() {
      pendingFiles.clear();
      inFlight.clear();
      set({
        conversations: {},
        loaded: false,
        activeId: null,
        threads: {},
        typing: {},
        presence: {},
        composer: {},
        highlight: null,
        unreadMarker: null,
        connection: 'connecting',
        scheduled: {},
      });
    },

    setConnection: (connection) => set({ connection }),

    /** Shows the saved offline copy immediately; fresh data replaces it once online. */
    hydrate(cache) {
      if (!cache?.conversations?.length || get().loaded) return;
      set({
        conversations: Object.fromEntries(cache.conversations.map((c) => [c.id, present(c)])),
        loaded: true,
        threads: Object.fromEntries(
          Object.entries(cache.threads || {}).map(([id, items]) => [
            id,
            { items, hasMore: true, loaded: true, loading: false, stale: true },
          ])
        ),
        composer: cache.drafts || {},
      });
    },

    // ---------------------------------------------------------------- conversations

    async loadConversations() {
      const { conversations } = await api('/api/conversations');
      const before = get().conversations;
      set({ conversations: Object.fromEntries(conversations.map((c) => [c.id, present(c, before[c.id])])), loaded: true });
      get().fetchPresence(conversations.flatMap((c) => c.participants.map((p) => p.id)));
      // Latest message of every chat + profile/group photos, so the list works offline too.
      keepOffline(conversations.map((c) => c.lastMessage).filter(Boolean));
      prefetchMedia(conversations.flatMap((c) => [c.avatarUrl, ...c.participants.map((p) => p.avatarUrl)]));
      get().backgroundSync(); // not awaited: runs quietly in the background
      // Daily Google backup, when it's on (a little later, so it doesn't slow the start).
      clearTimeout(backupTimer);
      backupTimer = setTimeout(() => {
        import('../lib/googleBackup.js')
          .then((b) => b.backUpIfDue({ chats: Object.values(get().conversations), me: meId() }))
          .catch(() => {});
      }, 60_000);
    },

    /**
     * Brings the messages saved on this device up to date for every chat, including chats
     * never opened (e.g. on a new phone), so they're there offline later. Runs one request at
     * a time, newest chats first, and steps aside while you send, open a chat or are on a call.
     */
    async backgroundSync() {
      const run = ++syncRun;
      const current = () => run === syncRun && isOnline();
      const busy = () =>
        inFlight.size > 0 ||
        Object.values(get().threads).some((t) => t.loading) ||
        !!useCall.getState().call;
      const chats = Object.values(get().conversations)
        .filter((c) => c.lastMessage)
        .sort((a, b) => ts(b.lastMessageAt) - ts(a.lastMessageAt));
      for (const c of chats) {
        if (!current()) return;
        const synced = syncedUpTo()[c.id];
        if (synced && ts(synced) >= ts(c.lastMessage.createdAt)) continue; // up to date
        let before;
        let complete = false;
        // Catch up to where the last sync stopped (up to 10 pages); a chat new to this device
        // gets its latest page (scrolling back loads more).
        for (let page = 0; page < (synced ? 10 : 1); page++) {
          while (busy() && current()) await sleep(700);
          if (!current()) return;
          const q = new URLSearchParams({ limit: '50' });
          if (before) q.set('before', before);
          let data;
          try {
            data = await api(`/api/conversations/${c.id}/messages?${q}`);
          } catch {
            return; // offline or server trouble: the next reconnect tries again
          }
          const { messages, hasMore } = data;
          if (!messages.length) {
            complete = true;
            break;
          }
          keepOffline(messages);
          // A chat already loaded on screen gets refreshed when it's next opened.
          patchThread(c.id, (t) => (t.loaded && get().activeId !== c.id ? { stale: true } : {}));
          const caughtUp = synced && ts(messages[0].createdAt) <= ts(synced);
          if (!hasMore || caughtUp || !synced) {
            complete = true;
            break;
          }
          before = messages[0].createdAt;
          await sleep(250);
        }
        if (complete) markSynced(c.id, c.lastMessage.createdAt);
        await sleep(300);
      }

      // 'Keep chats offline' (on by default): then the older history of every chat too, so
      // messages already read open without a connection. A page at a time, quietly.
      for (const c of chats) {
        if (!chatKeptOffline(c.id)) continue; // this chat's "Save chat for offline" is off
        let before = historyDone()[c.id];
        if (before === true) continue;
        before ||= await oldestStoredAt(c.id);
        if (!before) continue; // nothing on the device yet: the catch-up above comes first
        for (;;) {
          while (busy() && current()) await sleep(700);
          if (!current()) return;
          if (!chatKeptOffline(c.id)) break;
          let data;
          try {
            data = await api(`/api/conversations/${c.id}/messages?${new URLSearchParams({ limit: '100', before })}`);
          } catch {
            return;
          }
          const { messages, hasMore } = data;
          if (messages.length) keepOffline(messages);
          if (!hasMore || !messages.length) {
            markHistory(c.id, true);
            break;
          }
          before = messages[0].createdAt;
          markHistory(c.id, before);
          await sleep(400);
        }
      }
    },

    /** After a reconnect: refresh the list and the open chat, drop other cached threads. */
    async resync() {
      await get().loadConversations().catch(() => {});
      const { activeId } = get();
      // Keep what we have for offline use, but refetch each chat when it is next opened
      // (and allow scrolling further back again, now from the server).
      set((s) => ({
        threads: Object.fromEntries(
          Object.entries(s.threads).map(([id, t]) => [id, { ...t, stale: true, hasMore: true }])
        ),
      }));
      if (activeId) await get().loadMessages(activeId);
      get().retryPending();
    },

    async fetchPresence(userIds) {
      const me = meId();
      const ids = [...new Set(userIds)].filter((id) => id && id !== me).slice(0, 500);
      if (!ids.length) return;
      try {
        const { presence } = await emitAck('presence:get', { userIds: ids });
        set((s) => ({
          presence: {
            ...s.presence,
            ...Object.fromEntries(presence.map((p) => [p.userId, { online: p.online, lastSeen: p.lastSeen }])),
          },
        }));
      } catch {
        /* presence is best-effort */
      }
    },

    upsertConversation(conv) {
      if (conv?.type === 'self') return; // the hidden own-devices channel is never a chat
      const known = get().conversations[conv.id];
      set((s) => ({ conversations: { ...s.conversations, [conv.id]: present(conv, s.conversations[conv.id]) } }));
      if (!known) get().fetchPresence(conv.participants.map((p) => p.id));
    },

    removeConversation(id) {
      set((s) => {
        const conversations = { ...s.conversations };
        delete conversations[id];
        return { conversations, activeId: s.activeId === id ? null : s.activeId };
      });
    },

    async ensureConversation(id) {
      const existing = get().conversations[id];
      if (existing) return { conversation: existing, fetched: false };
      const { conversation } = await api(`/api/conversations/${id}`);
      get().upsertConversation(conversation);
      return { conversation, fetched: true };
    },

    async openDirect(userId) {
      const { conversation } = await api('/api/conversations/direct', { method: 'POST', body: { userId } });
      get().upsertConversation(conversation);
      get().openConversation(conversation.id);
      return conversation.id;
    },

    /**
     * A chat link (wa.me style) was opened: the chat with that person, with the link's message
     * typed in (not sent).
     */
    async openChatLink({ who, text }) {
      const { user } = await api(`/api/links/chat/${encodeURIComponent(who)}`);
      if (user.id === meId()) return toast('That’s your own chat link');
      const convId = await get().openDirect(user.id);
      if (text) get().setComposer(convId, { draft: text, prefilledAt: Date.now() });
      return convId;
    },

    /** "Reply privately" to someone's group message: our one-to-one chat, quoting it. */
    async replyPrivately(msg) {
      const group = get().conversations[msg.conversationId];
      const sender = group?.participants.find((p) => p.id === msg.sender);
      const quoteRef = {
        conversationId: msg.conversationId,
        messageId: msg.id,
        sender: msg.sender,
        senderName: sender?.name || 'Someone',
        chat: group?.name || 'Group',
        preview: previewText(msg).slice(0, 200),
      };
      const convId = await get().openDirect(msg.sender);
      get().setComposer(convId, { privateReply: quoteRef, replyTo: null, editing: null });
    },

    // ---- Selecting messages (copy, star, delete several at once)
    selection: null, // { convId, ids: [] }
    startSelection(msg) {
      set({ selection: { convId: msg.conversationId, ids: [msg.id] } });
    },
    toggleSelected(msg) {
      const sel = get().selection;
      if (!sel || sel.convId !== msg.conversationId) return;
      const ids = sel.ids.includes(msg.id) ? sel.ids.filter((x) => x !== msg.id) : [...sel.ids, msg.id];
      set({ selection: ids.length ? { ...sel, ids } : null });
    },
    clearSelection() {
      set({ selection: null });
    },

    async createGroup(data) {
      const { conversation } = await api('/api/conversations/group', { method: 'POST', body: data });
      get().upsertConversation(conversation);
      get().openConversation(conversation.id);
      return conversation;
    },

    async updateConversation(id, data) {
      const { conversation } = await api(`/api/conversations/${id}`, { method: 'PATCH', body: data });
      get().upsertConversation(conversation);
    },

    async setPrefs(id, prefs) {
      patchConversation(id, (c) => ({ me: { ...c.me, ...prefs } }));
      try {
        const { conversation } = await api(`/api/conversations/${id}/prefs`, { method: 'PATCH', body: prefs });
        get().upsertConversation(conversation);
      } catch (e) {
        toast(e.message, 'error');
        get().loadConversations().catch(() => {});
      }
    },

    async clearChat(id) {
      const { conversation } = await api(`/api/conversations/${id}/clear`, { method: 'POST' });
      get().upsertConversation(conversation);
      patchThread(id, () => ({ items: [], hasMore: false, loaded: true }));
      deleteStoredConversation(id);
    },

    openConversation(id) {
      if (get().selection && get().selection.convId !== id) set({ selection: null }); // (selecting ends with the chat)
      // Where the "N unread messages" line goes: remembered before the chat is marked read,
      // and kept while the chat stays open.
      const conv = id ? get().conversations[id] : null;
      const mine = conv?.participants.find((p) => p.id === meId());
      const unreadMarker =
        conv?.me?.unreadCount > 0 ? { convId: id, from: ts(mine?.lastReadAt), count: conv.me.unreadCount } : null;
      if (get().activeId !== id || unreadMarker) set({ unreadMarker });
      set({ activeId: id });
      useUI.getState().setInfoOpen(false);
      if (!id) return;
      e2ee.prepare(id); // encryption keys ready before the first message is typed
      get().loadScheduled(id);
      const t = get().threads[id];
      if ((!t?.loaded || t.stale) && !t?.loading) get().loadMessages(id);
      if (t?.loaded) get().markRead(id);
    },

    closeConversation: () => set({ activeId: null, selection: null }),

    // ---------------------------------------------------------------- messages

    async loadMessages(convId, { older = false } = {}) {
      const thread = get().threads[convId] || emptyThread();
      if (thread.loading || (older && !thread.hasMore)) return;
      patchThread(convId, () => ({ loading: true }));
      const oldest = thread.items.find((m) => !m.pending);

      // Opening a chat: show what's stored on the device straight away, then refresh.
      if (!older && (!thread.loaded || thread.stale)) {
        const local = await readMessages(convId, { limit: PAGE });
        if (local.length) {
          patchThread(convId, (t) => ({ items: mergeItems(local, t.items), loaded: true, stale: true, hasMore: true }));
        }
      }
      // Scrolling back: older messages saved on the device show at once; the server's copy
      // (fetched below) fills any gap.
      if (older && oldest) {
        const local = await readMessages(convId, { before: oldest.createdAt, limit: PAGE });
        if (local.length) patchThread(convId, (t) => ({ items: mergeItems(local, t.items) }));
      }

      try {
        const q = new URLSearchParams({ limit: String(PAGE) });
        if (older && oldest) q.set('before', oldest.createdAt);
        const { messages, hasMore } = await api(`/api/conversations/${convId}/messages?${q}`);
        keepOffline(messages);
        patchThread(convId, (t) => {
          if (older) return { items: mergeItems(messages, t.items), hasMore, loading: false };
          // Keep the history we already have when the newest page joins up with it. Only a
          // copy with a gap before the newest page is dropped from view (it stays on the
          // device and comes back when scrolling up), keeping messages still being sent.
          const kept = t.items.filter((m) => !m.pending && !m.partial);
          const newestKept = kept.length ? ts(kept[kept.length - 1].createdAt) : 0;
          const joinsUp = !hasMore || !kept.length || (messages.length > 0 && ts(messages[0].createdAt) <= newestKept);
          const base = t.stale && !joinsUp ? t.items.filter((m) => m.pending) : t.items;
          return {
            items: mergeItems(base, messages),
            hasMore: t.stale || !t.loaded ? hasMore : t.hasMore,
            loaded: true,
            loading: false,
            stale: false,
          };
        });
        if (!older) get().markRead(convId);
      } catch (e) {
        if (!isNetworkError(e)) {
          patchThread(convId, () => ({ loading: false }));
          toast(e.message, 'error');
          return;
        }
        // Offline: keep going from the copy stored on the device.
        if (older) {
          const local = oldest ? await readMessages(convId, { before: oldest.createdAt, limit: PAGE }) : [];
          patchThread(convId, (t) => ({
            items: mergeItems(local, t.items),
            hasMore: local.length === PAGE,
            loading: false,
          }));
        } else {
          patchThread(convId, () => ({ loaded: true, loading: false }));
        }
      }
    },

    /**
     * 'Save chat for offline': downloads a chat's whole history and every photo, video, voice
     * note and document in it (an explicit request, so the auto-download rules don't apply).
     * onProgress({ messages, files, saved, done }).
     */
    async saveChatOffline(convId, onProgress) {
      let before;
      let count = 0;
      const urls = new Set();
      for (;;) {
        const q = new URLSearchParams({ limit: '100' });
        if (before) q.set('before', before);
        const { messages, hasMore } = await api(`/api/conversations/${convId}/messages?${q}`);
        await saveMessages(messages);
        for (const item of mediaItemsOf(messages)) urls.add(item.url);
        count += messages.length;
        onProgress?.({ messages: count, files: urls.size, saved: 0, done: false });
        if (!hasMore || !messages.length) break;
        before = messages[0].createdAt;
      }
      let saved = 0;
      for (const url of urls) {
        await ensureMedia(url);
        onProgress?.({ messages: count, files: urls.size, saved: ++saved, done: false });
      }
      onProgress?.({ messages: count, files: urls.size, saved, done: true });
    },

    /**
     * One message fetched again from the server (a file shown as "on its way" whose arrival
     * this device may have missed, e.g. while the connection was coming back).
     */
    async refreshMessage(convId, id) {
      const m = get().threads[convId]?.items.find((x) => x.id === id);
      if (!m?.createdAt || !isOnline()) return;
      try {
        const after = new Date(ts(m.createdAt) - 1).toISOString();
        const { messages } = await api(`/api/conversations/${convId}/messages?after=${encodeURIComponent(after)}&limit=1`);
        const fresh = messages.find((x) => x.id === id);
        if (fresh && !fresh.uploading) {
          keepOffline([fresh]);
          addItems(convId, [fresh]);
        }
      } catch {
        /* tried again later */
      }
    },

    /** Loads older pages until the message is present, then asks the list to scroll to it. */
    async jumpTo(convId, messageId) {
      for (let i = 0; i < 25; i++) {
        const t = get().threads[convId];
        if (t?.items.some((m) => m.id === messageId)) break;
        if (t && !t.hasMore) break;
        await get().loadMessages(convId, { older: !!t?.loaded });
      }
      set({ highlight: { convId, id: messageId, at: Date.now() } });
    },

    markRead(convId) {
      const me = meId();
      const conv = get().conversations[convId];
      if (!conv?.me) return;
      clearChatNotifications(convId); // its notifications go, here and (via the server) on my other phones
      const items = get().threads[convId]?.items || [];
      const latest = [...items].reverse().find((m) => !m.pending);
      const upTo = latest?.createdAt || conv.lastMessage?.createdAt;
      if (!upTo) return;
      const mine = conv.participants.find((p) => p.id === me);
      if (conv.me.unreadCount === 0 && !conv.me.markedUnread && mine && ts(mine.lastReadAt) >= ts(upTo)) return;
      // (Reading it also clears "marked as unread", here and on the server.)
      patchConversation(convId, (c) => ({ me: { ...c.me, unreadCount: 0, unreadMentions: 0, markedUnread: false } }));
      emitAck('conversation:read', { conversationId: convId, upTo }).catch(() => {});
    },

    sendMessage(convId, { type = 'text', text = '', media, replyTo, forwarded = false, poll, statusRef, quoteRef, contact, contacts }) {
      const clientId = uid();
      const optimistic = {
        id: clientId,
        clientId,
        conversationId: convId,
        sender: meId(),
        type,
        text,
        media: media || null,
        replyTo: replyTo ? replyPreview(replyTo) : null,
        forwarded,
        // A reply to someone's status: { owner, preview, bg } (shown as a quote)
        ...(statusRef && { statusRef }),
        // A private reply to a group message: { conversationId, messageId, sender, senderName, chat, preview }
        ...(quoteRef && { quoteRef }),
        // A shared contact: { name?, phones: [{ number, label? }] } (encrypted like the rest)
        ...(contact && { contact }),
        ...(contacts && { contacts }), // [{ name?, phones }], up to 10
        ...(poll && {
          poll: { question: poll.question, options: poll.options.map((text, i) => ({ id: String(i), text })), multiple: !!poll.multiple, votes: [] },
        }),
        reactions: [],
        starred: false,
        createdAt: new Date().toISOString(),
        pending: true,
        status: 'pending',
      };
      addItems(convId, [optimistic]);
      patchConversation(convId, { lastMessage: optimistic, lastMessageAt: optimistic.createdAt });
      return get().deliver(optimistic);
    },

    // ---------------------------------------------------------------- scheduled messages

    /**
     * Schedules a text message: it's encrypted now, on this device, and the server sends that
     * copy at `sendAt` (even if this phone is off then). Its text is kept here to show it.
     */
    async scheduleMessage(convId, { text, replyTo }, sendAt) {
      // (Counts ones made offline too; the server checks again.)
      if ((get().scheduled[convId] || []).length >= SCHEDULE_PER_CHAT) throw new Error(scheduleLimitText);
      const clientId = uid();
      const at = new Date(sendAt).toISOString();
      const message = await encryptScheduled(convId, clientId, text, replyTo?.id, at);
      const body = { sendAt: at, message };
      try {
        const { scheduled } = await api(`/api/conversations/${convId}/scheduled`, { method: 'POST', body });
        if (!scheduled) return null; // (already sent)
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled([...(s.scheduled[convId] || []), withText(scheduled)]) } }));
        return scheduled;
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        // No connection: kept on this device and handed to the server as soon as there's one
        // (on a phone even with the app closed). If the time has passed by then, it goes at once.
        const item = { convId, clientId, body };
        storage.set(scheduledQueueKey(), [...scheduledQueue().filter((q) => q.clientId !== clientId), item]);
        queueRequestInBackground(`sched-${clientId}`, `/api/conversations/${convId}/scheduled`, { ...body, offline: true }, authToken());
        const local = queuedItem(item);
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled([...(s.scheduled[convId] || []), local]) } }));
        return local;
      }
    },

    /** Back online: hands messages scheduled while offline to the server. */
    async flushScheduledQueue() {
      for (const item of scheduledQueue()) {
        try {
          await api(`/api/conversations/${item.convId}/scheduled`, { method: 'POST', body: { ...item.body, offline: true } });
        } catch (e) {
          if (isNetworkError(e)) return; // still offline: next time
          // Refused (left the group...): show it as failed rather than lose it silently.
          toast(`A scheduled message couldn’t be sent: ${e.message}`, 'error');
        }
        storage.set(scheduledQueueKey(), scheduledQueue().filter((q) => q.clientId !== item.clientId));
        cancelBackground(`sched-${item.clientId}`);
        get().loadScheduled(item.convId);
      }
    },

    /** My scheduled messages in a chat (from the server; their text from this device). */
    async loadScheduled(convId) {
      try {
        const { scheduled } = await api(`/api/conversations/${convId}/scheduled`);
        // (Plus any made offline that haven't reached the server yet.)
        const waiting = scheduledQueue()
          .filter((q) => q.convId === convId && !scheduled.some((x) => x.clientId === q.clientId))
          .map(queuedItem);
        const before = get().scheduled[convId] || [];
        const list = sortScheduled([...scheduled.map(withText), ...waiting]);
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: list } }));
        // Forget the text of this chat's ones that have gone (sent or deleted).
        const live = new Set(list.map((x) => x.clientId));
        const gone = before.filter((x) => !live.has(x.clientId)).map((x) => x.clientId);
        if (gone.length) {
          const texts = scheduledTexts();
          for (const id of gone) delete texts[id];
          storage.set(scheduledTextKey(), texts);
        }
      } catch {
        /* offline: keep what's shown */
      }
    },

    async rescheduleMessage(convId, id, sendAt) {
      const local = scheduledQueue().find((q) => `local:${q.clientId}` === id);
      if (local) {
        // Not on the server yet: change it here (and in the phone's background sender).
        local.body.sendAt = new Date(sendAt).toISOString();
        storage.set(scheduledQueueKey(), scheduledQueue().map((q) => (q.clientId === local.clientId ? local : q)));
        await cancelBackground(`sched-${local.clientId}`);
        queueRequestInBackground(`sched-${local.clientId}`, `/api/conversations/${convId}/scheduled`, { ...local.body, offline: true }, authToken());
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled((s.scheduled[convId] || []).map((x) => (x.id === id ? queuedItem(local) : x))) } }));
        return;
      }
      const { scheduled } = await api(`/api/conversations/${convId}/scheduled/${id}`, { method: 'PATCH', body: { sendAt: new Date(sendAt).toISOString() } });
      set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled((s.scheduled[convId] || []).map((x) => (x.id === id ? withText(scheduled) : x))) } }));
    },

    /**
     * Changes a scheduled message's text (and/or time) before it goes out. The new text is
     * encrypted again here; the server refuses it if it's already being sent, or was changed
     * on another device meanwhile.
     */
    async editScheduled(convId, id, { text, sendAt }) {
      const item = (get().scheduled[convId] || []).find((x) => x.id === id);
      if (!item) throw new Error('Scheduled message not found (it may have been sent already)');
      const at = new Date(sendAt || item.sendAt).toISOString();
      const local = scheduledQueue().find((q) => `local:${q.clientId}` === id);
      const replyTo = local ? local.body.message.replyTo : item.replyTo;
      const textChanged = text != null && text !== item.text;
      const oldText = scheduledTexts()[item.clientId];
      const oldSent = e2ee.sentRecord(`c:${item.clientId}`);
      const message = textChanged ? await encryptScheduled(convId, item.clientId, text, replyTo, at) : null;
      if (local) {
        // Not on the server yet: change it here (and in the phone's background sender).
        local.body = { sendAt: at, message: message || local.body.message, ...(textChanged && { edited: true }) };
        storage.set(scheduledQueueKey(), scheduledQueue().map((q) => (q.clientId === local.clientId ? local : q)));
        await cancelBackground(`sched-${local.clientId}`);
        queueRequestInBackground(`sched-${local.clientId}`, `/api/conversations/${convId}/scheduled`, { ...local.body, offline: true }, authToken());
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled((s.scheduled[convId] || []).map((x) => (x.id === id ? queuedItem(local) : x))) } }));
        return;
      }
      try {
        const { scheduled } = await api(`/api/conversations/${convId}/scheduled/${id}`, {
          method: 'PATCH',
          body: { ...(sendAt && { sendAt: at }), ...(message && { message }), ...(item.version && { version: item.version }) },
        });
        set((s) => ({ scheduled: { ...s.scheduled, [convId]: sortScheduled((s.scheduled[convId] || []).map((x) => (x.id === id ? withText(scheduled) : x))) } }));
      } catch (e) {
        // Not changed: keep showing (and remembering) what will really be sent.
        if (textChanged) {
          storage.set(scheduledTextKey(), { ...scheduledTexts(), [item.clientId]: oldText });
          e2ee.restoreSent(`c:${item.clientId}`, oldSent);
        }
        if (e.status === 409 || e.status === 404) get().loadScheduled(convId);
        throw e;
      }
    },

    async cancelScheduled(convId, id) {
      const local = scheduledQueue().find((q) => `local:${q.clientId}` === id);
      if (local) {
        storage.set(scheduledQueueKey(), scheduledQueue().filter((q) => q.clientId !== local.clientId));
        await cancelBackground(`sched-${local.clientId}`);
        // (The background sender may have handed it over just now: delete it there too.)
        const { scheduled = [] } = await api(`/api/conversations/${convId}/scheduled`).catch(() => ({}));
        const there = scheduled.find((x) => x.clientId === local.clientId);
        if (there) await api(`/api/conversations/${convId}/scheduled/${there.id}`, { method: 'DELETE' }).catch(() => {});
      } else {
        await api(`/api/conversations/${convId}/scheduled/${id}`, { method: 'DELETE' });
      }
      set((s) => ({ scheduled: { ...s.scheduled, [convId]: (s.scheduled[convId] || []).filter((x) => x.id !== id) } }));
    },

    /** The server sent, changed or cancelled one of my scheduled messages. */
    onScheduledUpdate({ conversationId, sent, clientId }) {
      if (!conversationId) return;
      if (sent) {
        // It went out: tell me ("Scheduled message sent"), with its text if this device has it.
        const conv = get().conversations[conversationId];
        const text = (clientId && scheduledTexts()[clientId]) || '';
        const to = !conv ? 'your chat' : conv.type === 'group' ? conv.name : conv.participants.find((p) => p.id !== meId())?.name || 'your chat';
        const title = `Scheduled message sent to ${to}`;
        const preview = text ? plainMentions(text, conv, meId()).slice(0, 200) : 'Your scheduled message was sent';
        if (document.visibilityState !== 'visible') {
          showNotification(title, preview, () => get().openConversation(conversationId));
        } else if (!isViewing(conversationId)) {
          useUI.getState().showBanner({ title, text: preview, avatarUrl: conv ? chatAvatarUrl(conv) : null, conversationId });
        } else {
          toast('Scheduled message sent');
        }
      }
      get().loadScheduled(conversationId);
    },

    /** Optimistically shows a media message while the file uploads, then sends it. */
    sendMedia(convId, file, { type, text = '', duration, replyTo, viewOnce = false } = {}) {
      const clientId = uid();
      const optimistic = {
        id: clientId,
        clientId,
        conversationId: convId,
        sender: meId(),
        type,
        text,
        media: { url: URL.createObjectURL(file), name: file.name, size: file.size, mime: file.type, duration },
        replyTo: replyTo ? replyPreview(replyTo) : null,
        forwarded: false,
        ...(viewOnce && { viewOnce: true, openedBy: [] }),
        reactions: [],
        starred: false,
        createdAt: new Date().toISOString(),
        pending: true,
        status: 'pending',
        progress: 0,
        needsUpload: true,
      };
      pendingFiles.set(clientId, file);
      // Its tiny preview (and shape) for the person receiving it: made now, sent with its place in the chat.
      if (!viewOnce && (type === 'image' || type === 'video')) {
        thumbJobs.set(clientId, makeThumb(file, type).then((t) => {
          const now = get().threads[convId]?.items.find((x) => x.clientId === clientId);
          if (t && now?.media) patchItem(convId, clientId, { media: { ...now.media, ...t, duration: duration ?? t.duration } });
          return t;
        }));
      }
      // Also on the device, so it can still be sent after the app is closed and reopened.
      putStoredMedia(pendingKey(clientId), file);
      addItems(convId, [optimistic]);
      patchConversation(convId, { lastMessage: optimistic, lastMessageAt: optimistic.createdAt });
      return get().deliver(optimistic);
    },

    async deliver(msg) {
      const convId = msg.conversationId;
      if (inFlight.has(msg.clientId)) return;
      // Always work from the latest copy: a retry may pass a stale snapshot.
      const current = () => get().threads[convId]?.items.find((m) => m.clientId === msg.clientId) || msg;
      patchItem(convId, msg.clientId, { status: 'pending' });
      // Offline: keep it queued (clock icon). It is sent on reconnect, or on Android by the
      // background worker as soon as the network returns, even if the app is closed.
      if (!isOnline()) {
        if (!current().e2eeOut) {
          // The background sender never sends plain content into an encrypted chat: text is
          // encrypted now with this device's keys; attachments wait for the app (the file
          // has to be encrypted before it's uploaded).
          if (current().needsUpload) return;
          const out = await encryptOut(current(), { offline: true }).catch(() => null);
          if (!out) return; // can't encrypt offline: it goes when the app is back online
        }
        queueInBackground(current(), authToken(), fileFor(msg.clientId));
        return;
      }

      inFlight.add(msg.clientId);
      try {
        // Every message is end-to-end encrypted, the file before it's uploaded; nothing is
        // ever sent unencrypted. A retry reuses the same ciphertext.
        const encrypt = !current().e2eeOut;
        if (encrypt) await e2ee.whenStarted();
        if (encrypt && !e2ee.enabled()) throw new Error('Encryption isn’t running on this device, so nothing can be sent.');
        // A photo, video or file: it takes its place in the chat now and its file follows, so it
        // stays where it was sent (a big video isn't overtaken by what's sent after it) while
        // everything uploads at the same time. View once keeps the one-step way (the server needs
        // its file's address from the start).
        if (current().needsUpload && encrypt && !current().viewOnce) {
          await sendInPlace(convId, msg.clientId, current);
          return;
        }
        if (current().needsUpload) {
          // In memory normally; after an app restart it comes back from on-device storage.
          const file = pendingFiles.get(msg.clientId) || (await getStoredMedia(pendingKey(msg.clientId)));
          if (!file) throw new Error('File is no longer available');
          let body = file;
          let fileKey = null;
          if (encrypt) {
            const sealed = await encryptFile(file);
            body = sealed.blob;
            fileKey = { key: sealed.key, iv: sealed.iv, name: msg.media?.name || file.name, size: file.size, mime: file.type || msg.media?.mime };
          }
          const uploaded = await uploadFile(body, {
            // No extension: the bytes are opaque (and Cloudinary refuses .bin).
            name: fileKey ? 'encrypted' : msg.media?.name,
            onProgress: (progress) => patchItem(convId, msg.clientId, { progress }),
          });
          const remoteMedia = { ...uploaded, duration: msg.media?.duration, ...fileKey };
          // Keep our own copy under the real URL so it never needs downloading again
          // (not view-once media: it isn't kept on the phone).
          if (!msg.viewOnce) {
            await rememberMedia(uploaded.url, file);
            registerMediaKey(remoteMedia);
          }
          pendingFiles.delete(msg.clientId);
          deleteStoredMedia(pendingKey(msg.clientId));
          patchItem(convId, msg.clientId, { needsUpload: false, remoteMedia });
        }
        const { sent, message } = await inOrder(convId, async () => {
          if (encrypt) {
            const out = await encryptOut(current());
            if (!out) throw new Error('Couldn’t encrypt this message. Try again.');
          }
          const ready = current();
          const ack = await emitAck('message:send', { conversationId: convId, ...sendPayload(ready) }, 20000);
          return { sent: ready, message: ack.message };
        });
        if (sent.e2eeOut) e2ee.rememberSent(message.id, sent.e2eeOut.payload, sent.e2eeOut.ciphertext, { conv: convId, sender: meId(), at: message.createdAt }, sent.e2eeOut.missing);
        cancelBackground(msg.clientId);
        saveMessages([e2ee.reveal(message)]);
        addItems(convId, [message]);
        patchConversation(convId, (c) =>
          c.lastMessage?.clientId === message.clientId
            ? { lastMessage: e2ee.reveal(message), lastMessageAt: message.createdAt }
            : {}
        );
        if (useUI.getState().sounds) playSent();
      } catch (e) {
        if (isNetworkError(e)) {
          // Connection dropped mid-send: stay queued and try again automatically.
          patchItem(convId, msg.clientId, { status: 'pending' });
          // (A file not uploaded yet waits for the app: it has to be encrypted before it's uploaded.)
          if (!current().needsUpload) queueInBackground(current(), authToken(), fileFor(msg.clientId));
        } else {
          patchItem(convId, msg.clientId, { status: 'failed', error: e.message });
          toast(e.message, 'error');
        }
      } finally {
        inFlight.delete(msg.clientId);
      }
    },

    /**
     * Android: messages the background sender delivered while the app was closed. They are
     * marked as sent right away (works offline) and never uploaded or sent a second time.
     */
    async absorbBackgroundDeliveries() {
      const delivered = await takeDeliveredInBackground();
      for (const message of delivered) {
        const convId = message.conversationId;
        // Show it as sent straight away (the queued copy has the same clientId).
        addItems(convId, [message]);
        patchConversation(convId, (c) =>
          c.lastMessage?.clientId === message.clientId ? { lastMessage: message, lastMessageAt: message.createdAt } : {}
        );
        saveMessages([e2ee.reveal(message)]);
        e2ee.adoptSent(message).catch(() => {});
        // Then move our copy of the file under its real URL, so it never needs downloading.
        const clientId = message.clientId;
        pendingFiles.delete(clientId);
        (async () => {
          const file = await getStoredMedia(pendingKey(clientId));
          if (file && message.media?.url) await rememberMedia(message.media.url, file);
          await deleteStoredMedia(pendingKey(clientId));
        })().catch(() => {
          /* best effort: worst case the photo is downloaded again when viewed */
        });
      }
      return delivered.length;
    },

    /** Sends everything still queued (called on reconnect and when the app resumes). */
    async retryPending() {
      await get().absorbBackgroundDeliveries(); // don't resend what the background sender already sent
      for (const t of Object.values(get().threads)) {
        // (Also files whose message already has its place in the chat but hadn't finished uploading.)
        for (const m of t.items) if ((m.pending || m.needsUpload) && m.status === 'pending') get().deliver(m);
      }
      if (isOnline()) get().flushScheduledQueue();
    },

    /** Hands every queued message to the Android background sender (app going to background). */
    async queueAllInBackground() {
      for (const t of Object.values(get().threads)) {
        for (const m of t.items) {
          if (!m.pending || m.status !== 'pending') continue;
          let item = m;
          if (!m.e2eeOut) {
            if (m.needsUpload) continue; // the file must be encrypted first: sent by the app
            const out = await encryptOut(m, { offline: true }).catch(() => null);
            if (!out) continue; // sent by the app when it's open again
            item = { ...m, e2eeOut: out };
          }
          queueInBackground(item, authToken(), fileFor(m.clientId));
        }
      }
    },

    /** Shows decrypted text for every encrypted message on screen (keys just became available). */
    refreshRevealed() {
      e2ee.retryWaiting();
      set((s) => ({
        threads: Object.fromEntries(Object.entries(s.threads).map(([id, t]) => [id, { ...t, items: t.items.map(e2ee.reveal) }])),
        conversations: Object.fromEntries(
          Object.entries(s.conversations).map(([id, c]) => [id, c.lastMessage ? { ...c, lastMessage: e2ee.reveal(c.lastMessage) } : c])
        ),
      }));
    },

    /** An encrypted message was decrypted (or couldn't be): show it everywhere. */
    onRevealed(m) {
      if (!m?.conversationId) return;
      const shown = { text: m.text, type: m.type, media: m.media, poll: m.poll, viewOnce: m.viewOnce, forwarded: m.forwarded, statusRef: m.statusRef, quoteRef: m.quoteRef, contact: m.contact, contacts: m.contacts, e2eeState: m.e2eeState };
      patchItem(m.conversationId, m.id, shown);
      patchConversation(m.conversationId, (c) => (c.lastMessage?.id === m.id ? { lastMessage: { ...c.lastMessage, ...shown } } : {}));
      if (m.e2eeState === 'ok') patchStoredMessage({ id: m.id, conversationId: m.conversationId, ...shown });
      // Attachments of decrypted messages follow the auto-download rules like any other.
      if (m.e2eeState === 'ok' && m.media?.url && !m.viewOnce) keepOffline([m]);
    },

    /** A message of mine was sent again to someone who had no device (now it can reach them). */
    onResent({ id, conversationId, e2ee: copy, e2eePending }) {
      patchItem(conversationId, id, { e2ee: copy, e2eePending });
      patchStoredMessage({ id, conversationId, e2ee: copy });
    },

    async editMessage(msg, text) {
      patchItem(msg.conversationId, msg.id, { text, editedAt: new Date().toISOString() });
      try {
        if (msg.e2ee) {
          // An encrypted message is edited with a new ciphertext.
          const payload = { ...contentForEncryption(msg), text };
          const out = await e2ee.encryptMessage(msg.conversationId, payload);
          if (!out) throw new Error('Couldn’t encrypt the edit');
          e2ee.rememberSent(msg.id, payload, out.ciphertext, { conv: msg.conversationId, sender: meId(), at: msg.createdAt }, out.missing);
          await emitAck('message:edit', { messageId: msg.id, e2ee: { ciphertext: out.ciphertext, epoch: out.epoch } });
          patchItem(msg.conversationId, msg.id, { e2ee: { ...msg.e2ee, ciphertext: out.ciphertext, epoch: out.epoch } });
          return;
        }
        throw new Error('Messages sent before encryption can’t be edited');
      } catch (e) {
        patchItem(msg.conversationId, msg.id, { text: msg.text, editedAt: msg.editedAt });
        toast(e.message, 'error');
      }
    },

    async deleteMessage(msg, forEveryone) {
      if (msg.needsUpload && msg.reservedId) {
        // Its place is already in the chat (the others see it's coming): cancel it for everyone.
        cancelledUploads.add(msg.clientId);
        pendingFiles.delete(msg.clientId);
        deleteStoredMedia(pendingKey(msg.clientId));
        get().onMessageRemoved({ id: msg.id, conversationId: msg.conversationId });
        emitAck('message:delete', { messageId: msg.reservedId, forEveryone: true }).catch(() => {});
        return;
      }
      if (msg.pending) {
        pendingFiles.delete(msg.clientId);
        deleteStoredMedia(pendingKey(msg.clientId));
        get().onMessageRemoved({ id: msg.id, conversationId: msg.conversationId });
        return;
      }
      try {
        await emitAck('message:delete', { messageId: msg.id, forEveryone });
      } catch (e) {
        toast(e.message, 'error');
      }
    },

    /**
     * React like WhatsApp: one reaction per person; the same emoji again removes it. Shown at
     * once, then sent (live connection, or plain HTTP when it's down).
     */
    async react(msg, emoji) {
      const me = meId();
      const convId = msg.conversationId;
      const current = get().threads[convId]?.items.find((m) => m.id === msg.id) || msg;
      const before = current.reactions || [];
      const mine = before.find((r) => r.user === me);
      const next = before.filter((r) => r.user !== me);
      if (emoji && emoji !== mine?.emoji) next.push({ user: me, emoji });
      patchItem(convId, msg.id, { reactions: next });
      try {
        const body = { messageId: msg.id, emoji: emoji && emoji !== mine?.emoji ? emoji : null };
        const { reactions } = isOnline()
          ? await emitAck('message:react', body)
          : await api(`/api/messages/${msg.id}/react`, { method: 'POST', body: { emoji: body.emoji } });
        if (reactions) patchItem(convId, msg.id, { reactions });
      } catch (e) {
        patchItem(convId, msg.id, { reactions: before }); // put it back
        toast(isNetworkError(e) ? 'You’re offline. Try reacting again when connected.' : e.message, 'error');
      }
    },

    /** View once: fetch the photo/video (allowed once) and show it full screen. */
    async openViewOnce(msg) {
      try {
        const { url, type } = await api(`/api/messages/${msg.id}/open`, { method: 'POST' });
        patchItem(msg.conversationId, msg.id, { openedBy: [...new Set([...(msg.openedBy || []), meId()])] });
        if (msg.e2ee) {
          // Encrypted: download, decrypt in memory, show, then forget the file's key.
          if (!msg.media?.key) throw new Error('This photo can no longer be opened');
          const res = await fetch(mediaUrl(url));
          if (!res.ok) throw new Error('Couldn’t download it. Try again.');
          const blob = await decryptToBlob(await res.arrayBuffer(), msg.media);
          e2ee.forgetViewOnceKey(msg.id);
          patchItem(msg.conversationId, msg.id, { media: { ...msg.media, key: null, iv: null } });
          useUI.getState().setViewOnce({ url: URL.createObjectURL(blob), type: msg.type, text: msg.text, conversationId: msg.conversationId });
          return;
        }
        useUI.getState().setViewOnce({ url, type, text: msg.text, conversationId: msg.conversationId });
      } catch (e) {
        if (e.status === 410) patchItem(msg.conversationId, msg.id, { openedBy: [...new Set([...(msg.openedBy || []), meId()])] });
        toast(e.message, 'error');
      }
    },

    /** Vote in a poll (`options` replaces my vote; [] takes it back). Shown at once. */
    async vote(msg, options) {
      const me = meId();
      const before = msg.poll;
      const votes = [...before.votes.filter((v) => v.user !== me), ...options.map((option) => ({ user: me, option }))];
      patchItem(msg.conversationId, msg.id, { poll: { ...before, votes } });
      // Only the reply to my latest tap counts (quick taps can answer out of order).
      const seq = (voteSeq.get(msg.id) || 0) + 1;
      voteSeq.set(msg.id, seq);
      try {
        const { poll } = await api(`/api/messages/${msg.id}/vote`, { method: 'POST', body: { options } });
        // (Encrypted polls: the server only knows option numbers, so keep our question/options.)
        if (voteSeq.get(msg.id) === seq) patchItem(msg.conversationId, msg.id, { poll: { ...before, votes: poll.votes } });
      } catch (e) {
        if (voteSeq.get(msg.id) === seq) patchItem(msg.conversationId, msg.id, { poll: before });
        toast(e.message, 'error');
      }
    },

    async toggleStar(msg) {
      try {
        const { starred } = await api(`/api/messages/${msg.id}/star`, { method: 'POST' });
        patchItem(msg.conversationId, msg.id, { starred });
        patchStoredMessage({ id: msg.id, starred });
      } catch (e) {
        toast(e.message, 'error');
      }
    },

    /** Pin (or unpin) a message for everyone in the chat; the chat update arrives live. */
    async pinMessage(msg, pin) {
      try {
        const conv = get().conversations[msg.conversationId];
        if (pin && (conv?.pinned?.length || 0) >= 3 && !window.confirm('You can pin up to 3 messages. Replace the oldest pin?')) return;
        await api(`/api/messages/${msg.id}/pin`, { method: pin ? 'POST' : 'DELETE' });
        toast(pin ? 'Message pinned' : 'Message unpinned');
      } catch (e) {
        toast(e.message, 'error');
      }
    },

    forward(msg, convIds) {
      for (const convId of convIds) {
        // One message, as it was: the photo/video/file with its caption (encrypted again for
        // that chat when it's sent; every chat is end-to-end encrypted).
        get().sendMessage(convId, {
          type: msg.type,
          text: msg.text,
          media: msg.media ? { ...msg.media } : undefined,
          ...(msg.contact && { contact: msg.contact }),
          ...(msg.contacts && { contacts: msg.contacts }),
          forwarded: true,
        });
      }
    },

    setComposer(convId, patch) {
      set((s) => ({ composer: { ...s.composer, [convId]: { ...s.composer[convId], ...patch } } }));
    },

    sendTyping(convId, state) {
      emitVolatile('typing', { conversationId: convId, state });
    },

    // ---------------------------------------------------------------- realtime events

    /**
     * Messages that reached the phone by push (maybe while the app was closed): show them now,
     * even offline, instead of waiting for the server. The server's copy replaces them later.
     */
    async absorbPushedMessages() {
      const kept = await takeReceivedMessages();
      if (!kept.length) return;
      const me = meId();
      const messages = kept
        .map((k) => {
          if (k.message) {
            try {
              return JSON.parse(k.message);
            } catch {
              /* fall through to the preview */
            }
          }
          // Too long to fit in a push: show the preview until the full text loads.
          return {
            id: k.messageId,
            conversationId: k.conversationId,
            sender: k.senderId,
            type: 'text',
            text: k.text || '',
            media: null,
            reactions: [],
            createdAt: new Date(k.sentAt).toISOString(),
            partial: true,
          };
        })
        .filter((m) => m.id && m.conversationId && m.sender !== me)
        .sort((a, b) => ts(a.createdAt) - ts(b.createdAt));
      for (const msg of messages) {
        if (!get().conversations[msg.conversationId]) {
          saveMessages([msg]); // a chat we don't have yet: shown once it loads
          continue;
        }
        await get().onMessageNew(msg, { quiet: true });
      }
    },

    async onMessageNew(incoming, { quiet = false } = {}) {
      const me = meId();
      // Encrypted: decrypt first (the notification shows the real text).
      const msg = incoming?.e2ee ? await e2ee.revealNow(incoming) : incoming;
      const convId = msg.conversationId;
      let fetched = false;
      if (!get().conversations[convId]) {
        try {
          ({ fetched } = await get().ensureConversation(convId));
        } catch {
          return;
        }
      }
      if (quiet) {
        // Picked up from a push: skip if we already have it, or something newer.
        const conv = get().conversations[convId];
        const known = get().threads[convId]?.items.some((m) => m.id === msg.id) || conv?.lastMessage?.id === msg.id;
        if (known) return;
        keepOffline([msg]);
        if (get().threads[convId]?.loaded) addItems(convId, [msg]);
        if (conv && ts(conv.lastMessageAt) >= ts(msg.createdAt)) return;
      } else {
        keepOffline([msg]);
        if (get().threads[convId]?.loaded) addItems(convId, [msg]);
      }

      // Arrived live right after what was already synced: still complete, no refetch needed.
      const synced = syncedUpTo()[convId];
      const previous = get().conversations[convId]?.lastMessageAt;
      if (synced && previous && ts(synced) >= ts(previous) && ts(msg.createdAt) > ts(synced)) markSynced(convId, msg.createdAt);

      const mine = msg.sender === me;
      const mentionsMe = !!msg.mentions?.includes(me);
      // Calls I answered or declined are logged in the chat but aren't "unread"; missed ones are.
      const counts = !isCallMessage(msg) || msg.call.status === 'missed';
      patchConversation(convId, (c) => ({
        lastMessage: msg,
        lastMessageAt: msg.createdAt,
        me:
          c.me && !mine && counts && !fetched && !isViewing(convId)
            ? { ...c.me, unreadCount: c.me.unreadCount + 1, unreadMentions: (c.me.unreadMentions || 0) + (mentionsMe ? 1 : 0) }
            : c.me,
      }));
      if (mine) return; // sent from another of my devices

      get().onTyping({ conversationId: convId, userId: msg.sender, state: 'stop' });
      if (isViewing(convId)) {
        get().markRead(convId);
      } else {
        emitAck('message:delivered', { conversationId: convId, upTo: msg.createdAt }).catch(() => {});
      }

      const conv = get().conversations[convId];
      // Muted chats stay quiet unless I'm @mentioned.
      if (quiet || !conv || (conv.me?.muted && !mentionsMe) || isViewing(convId) || !counts) return; // already notified
      if (useUI.getState().sounds) playIncoming();
      const sender = conv.participants.find((p) => p.id === msg.sender);
      const title =
        conv.type === 'group'
          ? `${sender?.name || 'Someone'} ${mentionsMe ? 'mentioned you in' : '@'} ${conv.name}`
          : sender?.name || 'New message';
      if (document.visibilityState !== 'visible') {
        showNotification(title, previewText(msg), () => get().openConversation(convId));
      } else {
        // In the app but in another chat: a banner at the top, like WhatsApp.
        useUI.getState().showBanner({ title, text: previewText(msg), avatarUrl: chatAvatarUrl(conv), conversationId: convId });
      }
    },

    onMessageUpdated(patch) {
      const { id, conversationId, lastReaction, ...rest } = patch;
      const before = get().threads[conversationId]?.items.find((m) => m.id === id);
      if (rest.poll && before?.poll) rest.poll = { ...before.poll, votes: rest.poll.votes }; // new votes only
      if (rest.e2ee) {
        // An encrypted edit: decrypt the new version (the old text shows meanwhile).
        const shown = e2ee.reveal({ ...(before || {}), id, conversationId, createdAt: before?.createdAt || new Date().toISOString(), ...rest });
        rest.text = shown.text;
        rest.e2eeState = shown.e2eeState;
        // (Already readable here, e.g. a file that finished uploading: its file and kind too.)
        if (shown.e2eeState === 'ok' && !shown.e2eeStale) {
          rest.type = shown.type;
          rest.media = shown.media;
        }
      }
      patchItem(conversationId, id, { id, conversationId, ...rest });
      patchStoredMessage({ id, conversationId, ...rest });
      patchConversation(conversationId, (c) => ({
        ...(c.lastMessage?.id === id && { lastMessage: { ...c.lastMessage, ...rest } }),
        // The chat list shows the latest reaction ("Ann reacted 👍 to: …"); null = taken back.
        ...(lastReaction !== undefined && { lastReaction }),
      }));
      // Someone reacted to my message: a sound (and a desktop notification if the app is hidden).
      const me = meId();
      if (!lastReaction || lastReaction.user === me) return;
      const conv = get().conversations[conversationId];
      const author = lastReaction.author ?? before?.sender;
      if (author !== me || !conv || conv.me?.muted || isViewing(conversationId)) return;
      if (useUI.getState().sounds) playIncoming();
      const who = conv.participants.find((p) => p.id === lastReaction.user)?.name || 'Someone';
      const text = `${who} reacted ${lastReaction.emoji} to: “${lastReaction.preview}”`;
      if (document.visibilityState !== 'visible') {
        showNotification(conversationTitle(conv, me), text, () => get().openConversation(conversationId));
      } else {
        useUI.getState().showBanner({ title: conversationTitle(conv, me), text, avatarUrl: chatAvatarUrl(conv, me), conversationId });
      }
    },

    onMessageRemoved({ id, conversationId }) {
      deleteStoredMessage(id);
      patchThread(conversationId, (t) => ({ items: t.items.filter((m) => m.id !== id) }));
      const items = get().threads[conversationId]?.items || [];
      patchConversation(conversationId, (c) =>
        c.lastMessage?.id === id ? { lastMessage: items[items.length - 1] || null } : {}
      );
    },

    /** A message I had read was edited: the chat shows as unread again (unless I'm looking at it). */
    onMarked({ conversationId }) {
      patchConversation(conversationId, (c) => ({ me: { ...c.me, markedUnread: true } }));
      if (isViewing(conversationId)) get().markRead(conversationId); // (clears it at once, server too)
    },

    onReceipt({ conversationId, userId, kind, at, unreadCount }) {
      const me = meId();
      patchConversation(conversationId, (c) => ({
        participants: c.participants.map((p) =>
          p.id !== userId
            ? p
            : {
                ...p,
                lastDeliveredAt: maxIso(p.lastDeliveredAt, at),
                ...(kind === 'read' && { lastReadAt: maxIso(p.lastReadAt, at) }),
              }
        ),
        me:
          userId === me && kind === 'read' && c.me
            ? { ...c.me, unreadCount, markedUnread: false, ...(unreadCount === 0 && { unreadMentions: 0 }) }
            : c.me,
      }));
    },

    onTyping({ conversationId, userId, state }) {
      const timerKey = `${conversationId}:${userId}`;
      clearTimeout(typingTimers.get(timerKey));
      set((s) => {
        const conv = { ...(s.typing[conversationId] || {}) };
        if (state === 'stop') delete conv[userId];
        else conv[userId] = state;
        return { typing: { ...s.typing, [conversationId]: conv } };
      });
      if (state !== 'stop') {
        // Clear automatically in case the "stop" event is lost.
        typingTimers.set(
          timerKey,
          setTimeout(() => get().onTyping({ conversationId, userId, state: 'stop' }), 7000)
        );
      }
    },

    onPresence({ userId, online, lastSeen }) {
      set((s) => ({ presence: { ...s.presence, [userId]: { online, lastSeen: lastSeen ?? null } } }));
    },

    onUserUpdated(user) {
      set((s) => ({
        conversations: Object.fromEntries(
          Object.entries(s.conversations).map(([id, c]) => [
            id,
            c.participants.some((p) => p.id === user.id)
              ? present({
                  ...c,
                  // phone/email are replaced, not merged: absent means they're now private.
                  participants: c.participants.map((p) =>
                    p.id === user.id ? { ...p, ...user, phone: user.phone, email: user.email } : p
                  ),
                })
              : c,
          ])
        ),
      }));
    },

    /** Block or unblock someone (they aren't told). Refreshes the chat list. */
    async setBlocked(userId, blocked) {
      await api(`/api/users/${userId}/block`, { method: blocked ? 'POST' : 'DELETE' });
      await get().loadConversations().catch(() => {});
    },

    /** A group call started, changed or ended. */
    onGroupCall({ conversationId, groupCall }) {
      patchConversation(conversationId, { groupCall });
    },

    /** My contacts changed (address book sync, saved contact): show everyone's new names. */
    refreshNames() {
      set((s) => ({
        conversations: Object.fromEntries(Object.entries(s.conversations).map(([id, c]) => [id, present(c)])),
      }));
      setNativeNames(savedNames());
    },
  };
});

if (import.meta.env.DEV) window.__chat = useChat;

// Names follow my contacts: re-apply them when the address book or saved contacts change.
useContactMatches.subscribe((s, prev) => s.data !== prev.data && useChat.getState().refreshNames());
usePeople.subscribe((s, prev) => s.saved !== prev.saved && useChat.getState().refreshNames()); // handy for debugging in devtools

export const isCallMessage = (msg) => msg?.type === 'call' && !!msg.call;

const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * How a call entry reads for me: { title: 'Missed voice call', detail: 'No answer' | '2:31',
 * missed, outgoing }. The caller is the message's sender.
 */
export function callSummary(msg, me = meId()) {
  const { kind, status, duration } = msg.call;
  const outgoing = msg.sender === me;
  const noun = kind === 'video' ? 'video call' : 'voice call';
  const Noun = kind === 'video' ? 'Video call' : 'Voice call';
  if (msg.call.group) {
    // One entry for the whole group: those who took part see the length, the rest a missed call.
    const tookPart = (msg.call.participants || []).includes(me);
    if (tookPart && status === 'answered') return { title: `Group ${noun}`, detail: clock(duration), missed: false, outgoing, group: true };
    if (tookPart) return { title: `Group ${noun}`, detail: 'No one joined', missed: false, outgoing, group: true };
    return { title: `Missed group ${noun}`, detail: '', missed: true, outgoing: false, group: true };
  }
  if (status === 'answered') return { title: Noun, detail: clock(duration), missed: false, outgoing };
  if (outgoing) {
    return { title: Noun, detail: { declined: 'Declined', busy: 'Busy' }[status] || 'No answer', missed: false, outgoing };
  }
  if (status === 'declined') return { title: Noun, detail: 'Declined', missed: false, outgoing };
  return { title: `Missed ${noun}`, detail: '', missed: true, outgoing };
}

/** "You reacted 👍 to: “hi”" when the latest thing in a chat is a reaction, else null. */
export function reactionPreview(conv, me = meId()) {
  const r = conv?.lastReaction;
  if (!r || (conv.lastMessage && ts(conv.lastMessage.createdAt) > ts(r.at))) return null;
  const who = r.user === me ? 'You' : (conv.participants.find((p) => p.id === r.user)?.name || 'Someone').split(' ')[0];
  return `${who} reacted ${r.emoji} to: “${r.preview}”`;
}

export function previewText(msg) {
  if (!msg) return '';
  if (msg.deletedForEveryone) return 'This message was deleted';
  if (isCallMessage(msg)) {
    const { title, detail } = callSummary(msg);
    return `📞 ${title}${detail ? ` · ${detail}` : ''}`;
  }
  const labels = { image: '📷 Photo', video: '🎥 Video', voice: '🎤 Voice message', audio: '🎵 Audio', file: '📄 ' };
  if (msg.type === 'poll') return `📊 ${msg.poll?.question || 'Poll'}`;
  if (msg.type === 'payment' && msg.payment?.kind === 'group') return `💰 ${msg.payment.text || 'Group payments'}`;
  if (msg.type === 'payment' && msg.payment) {
    const amount = `KES ${Number(msg.payment.amount || 0).toLocaleString('en-KE')}`;
    return `💸 ${msg.payment.from === meId() ? `You sent ${amount}` : `Received ${amount}`}${msg.payment.note ? ` · ${msg.payment.note}` : ''}`;
  }
  if (msg.type === 'contact') return cardsSummary(cardsOf(msg));
  if (msg.viewOnce) return msg.type === 'video' ? '🎥 Video (view once)' : '📷 Photo (view once)';
  if (msg.e2ee && msg.e2eeState !== 'ok' && !msg.text) return msg.e2eeState === 'before' ? '🔒 Message from before this device was linked' : '🔒 Message';
  const text = plainMentions(msg.text, useChat.getState().conversations[msg.conversationId], meId());
  if (msg.type === 'text' || msg.type === 'system') return text;
  if (msg.type === 'file') return labels.file + (msg.media?.name || 'Document');
  return text ? `${labels[msg.type]} · ${text}` : labels[msg.type];
}
