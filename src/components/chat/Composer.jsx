import { useEffect, useRef, useState } from 'react';
import { BarChart3, Camera, Check, Clock, FileText, Image, Mic, Paperclip, Pencil, Reply, Send, Smile, Trash2, UserRound, X } from 'lucide-react';
import { ShareContactDialog } from './ContactShare.jsx';
import EmojiPicker from './EmojiPicker.jsx';
import AttachmentPreview from './AttachmentPreview.jsx';
import Menu from '../common/Menu.jsx';
import { PollComposer } from './Poll.jsx';
import { ScheduleDialog, ScheduledBar } from './Scheduled.jsx';
import { MENTION_TOKEN, mentionName, plainMentions } from '../../lib/mentions.js';
import { useMentions } from './useMentions.jsx';
import { fileKind, formatDuration } from '../../lib/format.js';
import { useAuth } from '../../store/auth.js';
import { canSendIn, conversationTitle, useChat } from '../../store/chat.js';
import { copyPicked, skippedText } from '../../lib/pickedFiles.js';
import { toast, useUI } from '../../store/ui.js';
import { SendMoneyDialog } from '../wallet/MoneyDialogs.jsx';
import { useGroupFinance } from '../../store/groupFinance.js';

const TYPING_THROTTLE_MS = 2500;
const TYPING_IDLE_MS = 4000;

function pickRecorderType() {
  if (typeof MediaRecorder === 'undefined') return null;
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? '';
}

function useVoiceRecorder(onDone, onState) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const rec = useRef(null);

  async function start() {
    const mimeType = pickRecorderType();
    if (mimeType === null || !navigator.mediaDevices?.getUserMedia) return toast('Voice notes are not supported here', 'error');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return toast('Microphone permission denied', 'error');
    }
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    const startedAt = Date.now();
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(rec.current?.timer);
      const { cancelled } = rec.current || {};
      rec.current = null;
      setRecording(false);
      setElapsed(0);
      onState('stop');
      const duration = (Date.now() - startedAt) / 1000;
      if (cancelled || duration < 0.6) return;
      const type = recorder.mimeType || chunks[0]?.type || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      onDone(new File(chunks, `voice-${Date.now()}.${ext}`, { type: type.split(';')[0] }), duration);
    };
    recorder.start(250);
    rec.current = {
      recorder,
      cancelled: false,
      timer: setInterval(() => {
        setElapsed((Date.now() - startedAt) / 1000);
        onState('recording');
      }, 500),
    };
    setRecording(true);
    onState('recording');
  }

  const stop = (cancel = false) => {
    if (!rec.current) return;
    rec.current.cancelled = cancel;
    rec.current.recorder.stop();
  };

  useEffect(() => () => stop(true), []);
  return { recording, elapsed, start, stop };
}

export default function Composer({ conv, droppedFiles, onDroppedHandled }) {
  const me = useAuth((s) => s.user?.id);
  const state = useChat((s) => s.composer[conv.id]) || {};
  const { sendMessage, sendMedia, editMessage, setComposer, sendTyping } = useChat.getState();
  const enterToSend = useUI((s) => s.enterToSend);
  const [text, setText] = useState(() => state.draft || '');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [attachMenu, setAttachMenu] = useState(null);
  const [paying, setPaying] = useState(false);
  // One-to-one chats: the gold KES button sends money to the other person (free).
  const myId = useAuth((s) => s.user?.id);
  const payPeer = conv.type === 'direct' ? conv.participants.find((p) => p.id !== myId) || null : null;
  const [files, setFiles] = useState(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [sharingContact, setSharingContact] = useState(false);
  const sendHold = useRef(null);
  const input = useRef(null);
  const fileInputs = { media: useRef(null), doc: useRef(null), camera: useRef(null) };
  const typing = useRef({ last: 0, idle: null });

  const { replyTo, editing, privateReply } = state;
  const backdrop = useRef(null);

  const setTyping = (st) => {
    clearTimeout(typing.current.idle);
    if (st === 'stop') {
      if (typing.current.last) sendTyping(conv.id, 'stop');
      typing.current.last = 0;
      return;
    }
    const now = Date.now();
    if (now - typing.current.last > TYPING_THROTTLE_MS) {
      sendTyping(conv.id, st);
      typing.current.last = now;
    }
    typing.current.idle = setTimeout(() => setTyping('stop'), TYPING_IDLE_MS);
  };

  const voice = useVoiceRecorder(
    (file, duration) => {
      sendMedia(conv.id, file, { type: 'voice', duration, replyTo });
      setComposer(conv.id, { replyTo: null });
    },
    (st) => (st === 'stop' ? setTyping('stop') : setTyping('recording'))
  );

  // Load the message being edited into the input.
  useEffect(() => {
    if (editing) {
      setText(
        editing.text.replace(MENTION_TOKEN, (token, label, id) => {
          const shown = mentionName(conv, id, label, me);
          mentions.remember(shown, token);
          return shown;
        })
      );
      input.current?.focus();
    }
  }, [editing]);

  useEffect(() => {
    if (replyTo) input.current?.focus();
  }, [replyTo]);

  // A chat link's message, typed in (also when this chat was already open).
  useEffect(() => {
    if (!state.prefilledAt) return;
    setText(state.draft || '');
    requestAnimationFrame(() => {
      input.current?.focus();
      const end = (state.draft || '').length;
      input.current?.setSelectionRange(end, end);
    });
  }, [state.prefilledAt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (droppedFiles?.length) {
      openFiles(droppedFiles);
      onDroppedHandled();
    }
  }, [droppedFiles, onDroppedHandled]);

  // Shared to ChatApp from another app (this chat was picked): the files, ready to send.
  const [sharedCaption, setSharedCaption] = useState('');
  useEffect(() => {
    if (!state.sharedAt || !state.sharedFiles?.length) return;
    setSharedCaption(state.sharedCaption || '');
    setFiles(state.sharedFiles);
    setComposer(conv.id, { sharedFiles: null, sharedCaption: null, sharedAt: null });
  }, [state.sharedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-grow the textarea.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  // Keep the draft when switching chats; stop "typing" when leaving.
  useEffect(
    () => () => {
      clearTimeout(typing.current.idle);
      if (typing.current.last) sendTyping(conv.id, 'stop');
    },
    [conv.id, sendTyping]
  );

  function updateText(value) {
    setText(value);
    if (!editing) setComposer(conv.id, { draft: value });
    if (value) setTyping('typing');
    else setTyping('stop');
  }

  const mentions = useMentions({ conv, me, text, update: updateText, input });

  function submit() {
    const body = mentions.withTokens(text.trim());
    if (!body) return;
    if (editing) {
      if (body !== editing.text) editMessage(editing, body);
      setComposer(conv.id, { editing: null });
      setText(state.draft || '');
      return;
    }
    sendMessage(conv.id, { text: body, replyTo, quoteRef: privateReply || undefined });
    setText('');
    setComposer(conv.id, { draft: '', replyTo: null, privateReply: null });
    setTyping('stop');
    input.current?.focus();
  }

  function onKeyDown(e) {
    if (mentions.onKeyDown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && enterToSend && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape' && (editing || replyTo || privateReply)) {
      setComposer(conv.id, { editing: null, replyTo: null, privateReply: null });
      if (editing) setText(state.draft || '');
    }
  }

  function onPaste(e) {
    const pasted = [...(e.clipboardData?.files || [])];
    if (pasted.length) {
      e.preventDefault();
      openFiles(pasted);
    }
  }

  function insertEmoji(emoji) {
    const el = input.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    updateText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  /** Each photo/video/document with its own caption (the reply goes with the first). */
  function sendFiles(items, { viewOnce = false } = {}) {
    items.forEach(({ file, caption }, i) => {
      if (file.size > 50 * 1024 * 1024) return toast(`${file.name} is larger than 50 MB`, 'error');
      sendMedia(conv.id, file, { type: fileKind(file), text: caption || '', replyTo: i === 0 ? replyTo : null, viewOnce });
    });
    setComposer(conv.id, { replyTo: null });
    setFiles(null);
  }

  /**
   * Picked, dropped or pasted files: copied into memory right away (a phone's picked file can
   * stop being readable soon after), then shown in the preview.
   */
  async function openFiles(list) {
    const { files: copies, skipped } = await copyPicked(list);
    if (skipped.length) toast(skippedText(skipped), 'error');
    if (copies.length) setFiles(copies);
  }

  if (conv.me?.blocked) {
    const peer = conv.participants.find((p) => p.id !== me);
    return (
      <button
        className="composer-locked blocked"
        onClick={() =>
          useChat
            .getState()
            .setBlocked(peer.id, false)
            .then(() => toast(`${peer.name} unblocked`))
            .catch((e) => toast(e.message, 'error'))
        }
      >
        You blocked this contact. Tap to unblock.
      </button>
    );
  }

  if (!canSendIn(conv, me)) {
    return <div className="composer-locked">Only admins can send messages to this group.</div>;
  }

  const who = replyTo && (replyTo.sender === me ? 'You' : conv.participants.find((p) => p.id === replyTo.sender)?.name || 'Someone');

  return (
    <div className="composer-wrap">
      {!editing && <ScheduledBar conv={conv} me={me} />}
      {privateReply && !editing && (
        <div className="composer-context">
          <Reply size={18} />
          <div className="composer-context-body">
            <strong>
              Replying privately to {privateReply.senderName} · {privateReply.chat}
            </strong>
            <span>{privateReply.preview}</span>
          </div>
          <button className="icon-btn" onClick={() => setComposer(conv.id, { privateReply: null })} aria-label="Cancel">
            <X size={18} />
          </button>
        </div>
      )}
      {(replyTo || editing) && (
        <div className="composer-context">
          {editing ? <Pencil size={18} /> : <Reply size={18} />}
          <div className="composer-context-body">
            <strong>{editing ? 'Edit message' : `Replying to ${who}`}</strong>
            <span>
              {plainMentions((editing || replyTo).text, conv, me) ||
                (editing || replyTo).media?.name ||
                'Media'}
            </span>
          </div>
          <button
            className="icon-btn"
            onClick={() => {
              setComposer(conv.id, { editing: null, replyTo: null });
              if (editing) setText(state.draft || '');
            }}
            aria-label="Cancel"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {mentions.picker}

      {emojiOpen && (
        <div className="composer-emoji">
          <EmojiPicker onPick={insertEmoji} onClose={() => setEmojiOpen(false)} />
        </div>
      )}

      <div className="composer">
        {voice.recording ? (
          <div className="recording">
            <button className="icon-btn danger" onClick={() => voice.stop(true)} aria-label="Cancel recording">
              <Trash2 size={20} />
            </button>
            <span className="rec-dot" />
            <span className="rec-time">{formatDuration(voice.elapsed)}</span>
            <span className="rec-hint">Recording…</span>
          </div>
        ) : (
          <>
            <button className="icon-btn" data-emoji-toggle onClick={() => setEmojiOpen((o) => !o)} aria-label="Emoji">
              <Smile size={22} />
            </button>
            {!editing && (
              <button
                className="icon-btn"
                aria-label="Attach"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setAttachMenu({ x: r.left, y: r.top - 260 });
                }}
              >
                <Paperclip size={21} />
              </button>
            )}
            {!editing && !text && conv.type === 'group' && (
              <button className="kes-btn" aria-label="Group payments" title="Group payments: harambee, chama, bill split" onClick={() => useGroupFinance.getState().openSheet(conv.id)}>
                KES
              </button>
            )}
            {!editing && !text && payPeer && (
              <button className="kes-btn" aria-label="Send money" title="Send money (free)" onClick={() => setPaying(true)}>
                KES
              </button>
            )}
            <div className="composer-field">
              <div ref={backdrop} className="composer-highlight" aria-hidden="true">
                {mentions.highlighted}
                {'​'}
              </div>
              <textarea
                ref={input}
                rows={1}
                value={text}
                placeholder="Type a message"
                onChange={(e) => {
                  updateText(e.target.value);
                  mentions.find(e.target.value, e.target.selectionStart);
                }}
                onScroll={(e) => {
                  if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop;
                }}
                onBlur={() => setTimeout(mentions.close, 150)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                maxLength={65536}
                aria-label="Message"
              />
            </div>
          </>
        )}

        {voice.recording ? (
          <button className="send-btn" onClick={() => voice.stop(false)} aria-label="Send voice message">
            <Send size={20} />
          </button>
        ) : text.trim() ? (
          <button
            className="send-btn"
            onClick={() => {
              if (sendHold.current === 'held') {
                sendHold.current = null;
                return; // (it was a long press: the schedule dialog is open)
              }
              submit();
            }}
            // Long-press (or right-click) Send: schedule it instead.
            onContextMenu={(e) => {
              if (editing) return;
              e.preventDefault();
              setScheduling(true);
            }}
            onPointerDown={() => {
              if (editing) return;
              clearTimeout(sendHold.timer);
              sendHold.current = null;
              sendHold.timer = setTimeout(() => {
                sendHold.current = 'held';
                navigator.vibrate?.(15);
                setScheduling(true);
              }, 550);
            }}
            onPointerUp={() => clearTimeout(sendHold.timer)}
            onPointerLeave={() => clearTimeout(sendHold.timer)}
            aria-label={editing ? 'Save edit' : 'Send'}
            title={editing ? undefined : 'Send (hold to schedule)'}
          >
            {editing ? <Check size={22} /> : <Send size={20} />}
          </button>
        ) : (
          <button className="send-btn" onClick={voice.start} aria-label="Record voice message">
            <Mic size={21} />
          </button>
        )}
      </div>

      {attachMenu && (
        <Menu
          x={attachMenu.x}
          y={attachMenu.y}
          onClose={() => setAttachMenu(null)}
          items={[
            { label: 'Photos & videos', icon: Image, onClick: () => fileInputs.media.current.click() },
            { label: 'Camera', icon: Camera, onClick: () => fileInputs.camera.current.click() },
            { label: 'Document', icon: FileText, onClick: () => fileInputs.doc.current.click() },
            { label: 'Contact', icon: UserRound, onClick: () => setSharingContact(true) },
            { label: 'Poll', icon: BarChart3, onClick: () => setPollOpen(true) },
            { label: 'Schedule message', icon: Clock, onClick: () => setScheduling(true) },
          ]}
        />
      )}
      {[
        ['media', 'image/*,video/*', true, undefined],
        ['camera', 'image/*', false, 'environment'],
        ['doc', '*/*', true, undefined],
      ].map(([key, accept, multiple, capture]) => (
        <input
          key={key}
          ref={fileInputs[key]}
          type="file"
          hidden
          accept={accept}
          multiple={multiple}
          capture={capture}
          onChange={(e) => {
            const list = [...e.target.files];
            e.target.value = '';
            if (list.length) openFiles(list);
          }}
        />
      ))}

      {paying && payPeer && (
        <SendMoneyDialog peer={{ id: payPeer.id, name: conversationTitle(conv, myId) }} conversationId={conv.id} onClose={() => setPaying(false)} />
      )}
      {pollOpen && (
        <PollComposer
          onClose={() => setPollOpen(false)}
          onSend={(poll) => {
            sendMessage(conv.id, { type: 'poll', poll, replyTo });
            setComposer(conv.id, { replyTo: null });
            setPollOpen(false);
          }}
        />
      )}
      {sharingContact && <ShareContactDialog conv={conv} onClose={() => setSharingContact(false)} />}
      {scheduling && (
        <ScheduleDialog
          conv={conv}
          text={text}
          replyTo={replyTo}
          toTokens={mentions.withTokens}
          onClose={() => setScheduling(false)}
          onScheduled={() => {
            setText('');
            setComposer(conv.id, { draft: '', replyTo: null });
          }}
        />
      )}
      {files && (
        <AttachmentPreview
          files={files}
          conv={conv}
          me={me}
          title={conversationTitle(conv, me)}
          initialCaption={sharedCaption}
          onCancel={() => {
            setFiles(null);
            setSharedCaption('');
          }}
          onSend={(...args) => {
            setSharedCaption('');
            sendFiles(...args);
          }}
        />
      )}
    </div>
  );
}
