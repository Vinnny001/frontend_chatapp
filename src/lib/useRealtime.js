import { useEffect } from 'react';
import { api } from './api.js';
import { App as CapacitorApp } from '@capacitor/app';
import { Network } from '@capacitor/network';
import { connectSocket, disconnectSocket, setAppActive } from './socket.js';
import { requestNotificationPermission } from './notify.js';
import { clearCache, loadCache, saveCache } from './cache.js';
import { closeLocalDb, openLocalDb } from './localdb.js';
import { applySyncedContacts, autoSyncContacts, cachedContactMatches, contactMatchesFor, setAddressBookListener, useContactMatches } from './contacts.js';
import { loadSavedContacts, resetPeople } from '../store/people.js';
import { setupPush } from './push.js';
import { clearNativeSession, onNativeAction, setNativeSession } from './native.js';
import { keepingChats, useAuth } from '../store/auth.js';
import { useCall } from '../store/call.js';
import { onCallKeyRequest, useGroupCall } from '../store/groupCall.js';
import { useChat } from '../store/chat.js';
import { toast } from '../store/ui.js';
import { loginRequests } from '../components/LoginRequestPrompt.jsx';
import * as e2ee from './e2ee/index.js';
import { useStatus } from '../store/status.js';
import { supportUpdated } from './supportEvents.js';
import { adminUpdated } from '../store/admin.js';
import { useWallet } from '../store/wallet.js';
import { useGroupFinance } from '../store/groupFinance.js';
import { tokenDeviceId } from './device.js';
import { receiveShare } from '../components/chat/ShareTargetDialog.jsx';

/** Resolves once the chat list has loaded (from the server or this device's copy). */
const whenChatsLoaded = () =>
  new Promise((resolve) => {
    if (useChat.getState().loaded) return resolve();
    const off = useChat.subscribe((s) => {
      if (!s.loaded) return;
      off();
      resolve();
    });
    return undefined;
  });

/** Owns the realtime connection for the signed-in session and routes events into the stores. */
/**
 * `session`: "userId:deviceId" of the signed-in device (renewing its login doesn't restart
 * anything; signing in or out does).
 */
export function useRealtime(session) {
  useEffect(() => {
    const { token } = useAuth.getState();
    if (!session || !token) return undefined;
    const userId = useAuth.getState().user?.id;
    const chat = useChat.getState();
    const calls = useCall.getState();
    const cleanups = [];

    // 0) End-to-end encryption: this device's keys (decrypted messages show as they're ready).
    cleanups.push(e2ee.onRevealed((m) => useChat.getState().onRevealed(m)));
    cleanups.push(e2ee.onResent((m) => useChat.getState().onResent(m)));
    // My own devices share contacts and history over their encrypted channel.
    e2ee.setSyncHooks({
      onContacts: (deviceId, entries, at) => applySyncedContacts(userId, deviceId, entries, at),
      ownContacts: () => cachedContactMatches(userId)?.registered || null,
      onHistory: () => {
        useChat.getState().refreshRevealed();
        useStatus.getState().reloadSoon(); // status updates that came with it
      },
    });
    setAddressBookListener((result) => e2ee.shareContacts(result.registered));
    const e2eeReady = e2ee.start({ userId, deviceId: tokenDeviceId(token) }).catch(() => {});

    // 1) Show the saved offline copy straight away, then refresh from the server.
    openLocalDb(userId);
    // Names people are shown under come from my contacts, so load those before the chats.
    useContactMatches.setState({ userId, data: contactMatchesFor(userId) });
    loadSavedContacts(userId).catch(() => {}); // offline: the saved copy is used
    chat.hydrate(loadCache(userId));
    // Messages saved before the keys were loaded get their text once they are.
    e2eeReady.then(() => useChat.getState().refreshRevealed());
    // My other devices share history and contacts with this one, if it syncs (null = never asked: syncs).
    e2eeReady
      .then(() => api('/api/devices'))
      .then(({ devices }) => devices.find((d) => d.current)?.sync !== false && e2ee.startOwnDevices())
      .catch(() => {});
    // Android: mark messages the background sender delivered while we were closed as sent,
    // and show messages that arrived by push while we were closed (works offline).
    chat.absorbBackgroundDeliveries();
    chat.absorbPushedMessages();
    let initialLoadOk = true;
    const conversationsLoaded = chat.loadConversations().catch((e) => {
      initialLoadOk = false;
      if (e.status !== 0) toast(e.message, 'error'); // offline is expected, not an error
    });
    // Encrypted messages that came while this device was away: read them all, in order.
    const readMissed = () =>
      e2ee.readBacklog(Object.values(useChat.getState().conversations).filter((c) => c.e2ee).map((c) => c.id));
    Promise.all([e2eeReady, conversationsLoaded]).then(readMissed);
    e2eeReady.then(() => useStatus.getState().load()).catch(() => {}); // (the dot on the Status button)
    requestNotificationPermission();
    useAuth.getState().refreshMe().catch(() => {}); // fresh profile (e.g. admin access)
    // Android: notification buttons (Reply, Mark as read, Decline) work with the app closed.
    setNativeSession(token);
    const openChat = (conversationId) => {
      const chat = useChat.getState();
      chat.ensureConversation(conversationId).then(() => chat.openConversation(conversationId)).catch(() => {});
    };
    cleanups.push(
      onNativeAction((data) => {
        const { action, conversationId, callId, locked, returnAfter, group } = data;
        // Shared to ChatApp from another app: pick a chat (once the chat list is there).
        if (action === 'share') whenChatsLoaded().then(() => receiveShare(data));
        if (action === 'open' && conversationId) openChat(conversationId);
        // "Answer" on the ringing notification: pick up as soon as the call reaches the app.
        if (action === 'answer' && callId && group) {
          // "Join" on a ringing group call.
          if (returnAfter) useCall.getState().setExternal(callId, { locked, connected: () => !!useGroupCall.getState().active });
          useGroupCall.getState().join(conversationId);
        } else if (action === 'answer' && callId) useCall.getState().answerWhenReady(callId, { locked, returnAfter });
      })
    );
    // Phones: Android shows one permission prompt at a time and drops a second request made
    // while one is open, so ask in turn: notifications first, then contacts.
    (async () => {
      // Push notifications for new messages (tap one to open that chat).
      // (Never let a stuck push setup hold up the contacts sync.)
      await Promise.race([
        setupPush(openChat).catch((err) => console.warn('Push setup failed', err)),
        new Promise((resolve) => setTimeout(resolve, 20000)),
      ]);
      // Contacts: ask once and keep "who's on ChatApp" in sync.
      const state = await autoSyncContacts(userId).catch(() => null);
      if (state === 'limited') {
        toast('ChatApp can only see some of your contacts. Allow full access in Settings → ChatApp → Contacts.');
      }
    })();

    // 2) Keep the offline copy up to date (debounced).
    let saveTimer = null;
    const saveNow = () => {
      clearTimeout(saveTimer);
      saveCache(userId, useChat.getState());
    };
    cleanups.push(
      useChat.subscribe((s, prev) => {
        if (s.conversations === prev.conversations && s.threads === prev.threads && s.composer === prev.composer) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveNow, 1000);
      })
    );
    window.addEventListener('pagehide', saveNow);
    cleanups.push(() => window.removeEventListener('pagehide', saveNow));

    // 3) Realtime connection.
    const socket = connectSocket();
    let everConnected = false;

    socket.on('connect', () => {
      chat.setConnection('online');
      // (Back after a break: device or key changes may have been missed while disconnected.)
      if (everConnected) e2ee.forgetRosters();
      if (everConnected || !initialLoadOk) Promise.resolve(chat.resync()).finally(readMissed);
      else chat.retryPending();
      everConnected = true;
    });
    socket.on('disconnect', (reason) => {
      chat.setConnection('offline');
      // The server closed us (this device was signed out, or the account disabled): socket.io
      // doesn't retry on its own. Reconnecting gets "unauthorized" (→ signed out here) or,
      // for a server restart, simply reconnects.
      if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 500);
    });
    socket.io.on('reconnect_attempt', () => chat.setConnection('connecting'));
    socket.on('connect_error', (err) => {
      chat.setConnection('offline');
      // The sign-in ended: ran out ('expired': this device's chats are kept), or signed out
      // from another device / password changed ('revoked').
      if (err.message === 'unauthorized') useAuth.getState().logout({ server: false, reason: err.data?.reason });
    });

    socket.on('message:new', (m) => useChat.getState().onMessageNew(m));
    socket.on('message:updated', (p) => useChat.getState().onMessageUpdated(p));
    socket.on('conversation:marked', (p) => useChat.getState().onMarked(p));
    socket.on('scheduled:update', (p) => useChat.getState().onScheduledUpdate(p));
    // Help: support replied to one of my requests (or an admin's inbox changed).
    socket.on('support:update', (p) => supportUpdated(p));
    // Admins: a new report (or one was handled): the badge and the admin page refresh.
    socket.on('admin:update', (p) => adminUpdated(p));
    // My wallet changed (a top-up arrived, money received, a withdrawal paid or failed).
    socket.on('wallet:update', (p) => useWallet.getState().onUpdate(p));
    // Group payments changed (a vote, an item, a contribution, a withdrawal, a dispute…).
    socket.on('group-finance:update', (p) => useGroupFinance.getState().onUpdate(p));
    socket.on('verification:update', () => useGroupFinance.getState().loadVerification().catch(() => {}));
    socket.on('message:removed', (p) => useChat.getState().onMessageRemoved(p));
    socket.on('receipt', (r) => useChat.getState().onReceipt(r));
    socket.on('typing', (t) => useChat.getState().onTyping(t));
    socket.on('presence', (p) => useChat.getState().onPresence(p));
    socket.on('conversation:upsert', (c) => useChat.getState().upsertConversation(c));
    socket.on('conversation:removed', ({ conversationId }) => useChat.getState().removeConversation(conversationId));
    socket.on('user:updated', (u) => {
      useChat.getState().onUserUpdated(u);
      const me = useAuth.getState().user;
      if (me?.id === u.id) useAuth.getState().setUser({ ...me, ...u, lastSeen: me.lastSeen });
    });

    socket.on('groupcall:update', (p) => {
      useChat.getState().onGroupCall(p);
      useGroupCall.getState().onUpdate(p);
    });
    socket.on('mls:welcome', () => e2ee.onWelcome().then(() => useChat.getState().refreshRevealed()));
    // Someone's devices changed (e.g. signed in again): messages that couldn't reach them go again.
    socket.on('mls:roster', () => {
      e2ee.forgetRosters();
      e2ee.resendSoon();
    });
    socket.on('mls:commit', (p) => {
      e2ee.noteCommit(p);
      e2ee.resendSoon();
    });
    socket.on('mls:sync', () => e2ee.pullOwnDevices());
    // Status updates: someone posted (or deleted) one, or viewed mine.
    socket.on('status:new', () => useStatus.getState().reloadSoon());
    socket.on('status:removed', (p) => useStatus.getState().onRemoved(p));
    socket.on('status:view', () => useStatus.getState().reloadSoon());
    socket.on('groupcall:key-request', onCallKeyRequest);
    socket.on('conversation:upsert', (c) => e2ee.forgetRosters(c.id)); // members may have changed
    socket.on('login:request', loginRequests.add);
    socket.on('login:request:done', loginRequests.done);
    socket.on('call:incoming', calls.onIncoming);
    socket.on('call:accepted', calls.onAccepted);
    socket.on('call:rejected', calls.onRejected);
    socket.on('call:ended', calls.onEnded);
    socket.on('call:signal', calls.onSignal);
    socket.on('call:handled-elsewhere', calls.onHandledElsewhere);

    // 4) Follow the device's network state: drop the socket as soon as the phone goes offline
    //    (so new messages queue instead of waiting on a dead connection) and reconnect the
    //    moment it comes back instead of waiting for socket.io's backoff.
    const onOnline = () => {
      if (!socket.connected) socket.connect();
    };
    const onOffline = () => {
      socket.disconnect();
      chat.setConnection('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    cleanups.push(() => window.removeEventListener('online', onOnline));
    cleanups.push(() => window.removeEventListener('offline', onOffline));
    const netHandle = Network.addListener('networkStatusChange', (status) => (status.connected ? onOnline() : onOffline()));
    cleanups.push(() => netHandle.then((h) => h.remove()).catch(() => {}));

    // 5) App lifecycle (Capacitor): leaving → save + hand queued messages to the background
    //    sender; coming back → send whatever is still queued.
    const appHandle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      setAppActive(isActive);
      if (!isActive) {
        saveNow();
        useChat.getState().queueAllInBackground();
      } else {
        onOnline();
        // Notifications stay until their chat is read (like WhatsApp); the open chat is read now.
        useChat.getState().absorbPushedMessages();
        useChat.getState().retryPending();
        autoSyncContacts(userId, { minAgeMs: 10 * 60 * 1000 }).catch(() => {}); // new contacts on the phone
      }
    });
    cleanups.push(() => appHandle.then((h) => h.remove()).catch(() => {}));

    const onVisible = () => {
      setAppActive(document.visibilityState === 'visible');
      if (document.visibilityState !== 'visible') return;
      const { activeId, markRead } = useChat.getState();
      if (activeId) markRead(activeId);
      useCall.getState().onAppVisible();
    };
    document.addEventListener('visibilitychange', onVisible);
    cleanups.push(() => document.removeEventListener('visibilitychange', onVisible));

    return () => {
      cleanups.forEach((fn) => fn());
      if (useAuth.getState().token) saveNow();
      else if (keepingChats()) {
        // Signed out keeping this device's chats (for signing in again here).
        saveNow();
        clearNativeSession();
        resetPeople();
        closeLocalDb(userId);
      } else {
        // Signed out: don't leave their chats or media on the device.
        clearNativeSession();
        resetPeople();
        useContactMatches.setState({ userId: null, data: null });
        clearCache(userId);
        closeLocalDb(userId, { erase: true });
      }
      disconnectSocket();
      useCall.getState().call && useCall.getState().finish('Signed out');
      useGroupCall.getState().leave();
      useChat.getState().reset();
    };
  }, [session]);
}
