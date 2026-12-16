import { memo, useEffect, useRef, useState } from 'react';
import {
  Ban,
  CheckSquare,
  ChevronDown,
  MessageCircle,
  CloudDownload,
  CloudOff,
  Copy,
  Download,
  FileText,
  Forward,
  Info,
  Lock,
  LockOpen,
  CheckCircle2,
  Wallet,
  Pencil,
  Phone,
  Pin,
  PinOff,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Play,
  Reply,
  RotateCw,
  SmilePlus,
  Smartphone,
  Star,
  StarOff,
  Trash2,
  Video,
  Share2,
  ArrowDown,
  X,
} from 'lucide-react';
import Ticks from '../common/Ticks.jsx';
import Menu, { useContextMenu } from '../common/Menu.jsx';
import VoicePlayer from './VoicePlayer.jsx';
import EmojiPicker from './EmojiPicker.jsx';
import MessageInfo from './MessageInfo.jsx';
import Avatar from '../common/Avatar.jsx';
import OfficialBadge from '../common/OfficialBadge.jsx';
import Modal from '../common/Modal.jsx';
import { useAuth } from '../../store/auth.js';
import { QUICK_REACTIONS } from '../../lib/emoji.js';
import { formatBytes, formatTime, linkify } from '../../lib/format.js';
import { ContactCards } from './ContactShare.jsx';
import { cardsOf, cardsSummary } from '../../lib/contactCard.js';
import { cancelDownload, capturePoster, ensureMedia, mediaKind, useDownloadProgress, useIsStored, useMediaSrc, useVideoPoster } from '../../lib/media.js';
import { shareFile } from '../../lib/share.js';
import { useConnectionKind } from '../../lib/network.js';
import { openDocument } from '../../lib/deviceFiles.js';
import { canSendIn, callSummary, isCallMessage, messageStatus, peerOf, useChat } from '../../store/chat.js';
import { mentionName, plainMentions, splitMentions } from '../../lib/mentions.js';
import { inviteCodeOf } from '../../lib/invites.js';
import { chatLinkOf } from '../../lib/chatLinks.js';
import { api } from '../../lib/api.js';
import { openStatusFromRef } from '../../store/status.js';
import { contentOf } from '../../lib/e2ee/index.js';
import { PollBody } from './Poll.jsx';
import { ViewOnceBody } from './ViewOnce.jsx';
import { useCall } from '../../store/call.js';
import { useGroupCall } from '../../store/groupCall.js';
import { toast, useUI } from '../../store/ui.js';
import { GroupFinanceCard } from '../groups/GroupMoney.jsx';

const EDIT_WINDOW_MS = 24 * 3600 * 1000;
const DELETE_WINDOW_MS = 48 * 3600 * 1000;
const EMOJI_ONLY = /^(\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}‍️]|\s)+$/u;

function RichText({ text, conv, me }) {
  const [menu, setMenu] = useState(null); // { x, y, id, name }
  const pieces = splitMentions(text).flatMap((piece, j) =>
    typeof piece === 'string' ? (
      <Linked key={j} text={piece} />
    ) : (
      // A mention, as on WhatsApp: tap it to message that person.
      <button
        key={j}
        type="button"
        className={`mention ${piece.mention.id === me ? 'me' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          if (piece.mention.id === me) return;
          setMenu({ x: e.clientX, y: e.clientY, id: piece.mention.id, name: mentionName(conv, piece.mention.id, piece.mention.label, me) });
        }}
      >
        {mentionName(conv, piece.mention.id, piece.mention.label, me)}
      </button>
    )
  );
  return (
    <>
      {pieces}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: `Message ${menu.name}`, icon: MessageCircle, onClick: () => useChat.getState().openDirect(menu.id).catch((err) => toast(err.message, 'error')) },
            {
              label: 'View profile',
              icon: Info,
              onClick: () => openProfile(menu.id),
            },
          ]}
        />
      )}
    </>
  );
}

/** Someone's profile card (as from their photo in a group, like WhatsApp). */
async function openProfile(userId) {
  try {
    const { conversation } = await api('/api/conversations/direct', { method: 'POST', body: { userId } });
    useChat.getState().upsertConversation(conversation);
    useUI.getState().setProfilePreview(conversation.id);
  } catch (err) {
    toast(err.message, 'error');
  }
}

/** A photo, video, voice note or document from a chat, to another app (WhatsApp, Gmail...). */
async function shareMedia(msg, conv, me) {
  const { media } = msg;
  const caption = msg.text ? plainMentions(msg.text, conv, me) : '';
  // (A big file takes a moment to hand over: say so straight away.)
  if ((media.size || 0) > 2 * 1024 * 1024) toast('Preparing to share…');
  try {
    const local = String(media.url).startsWith('blob:');
    const blob = local ? await fetch(media.url).then((r) => r.blob()) : await ensureMedia(media.url);
    if (!blob) return toast('Couldn’t download it. Check your connection.', 'error');
    const ext = { image: 'jpg', video: 'mp4', voice: 'webm', audio: 'mp3' }[msg.type] || 'bin';
    const name = media.name || `ChatApp ${msg.type} ${msg.createdAt.slice(0, 10)}.${ext}`;
    const typed = blob.type ? blob : new Blob([blob], { type: media.mime || 'application/octet-stream' });
    await shareFile(typed, name, { title: 'Share', key: local ? undefined : media.url, text: caption });
  } catch (err) {
    toast(err.message, 'error');
  }
  return undefined;
}

function Linked({ text }) {
  return linkify(text).map((part, i) => {
    if (typeof part === 'string') return part;
    if (part.phone) {
      return (
        <button
          key={i}
          type="button"
          className="phone-link"
          onClick={(e) => {
            e.stopPropagation();
            useUI.getState().openPhoneMenu({ x: e.clientX, y: e.clientY, phone: part.phone });
          }}
        >
          {part.phone}
        </button>
      );
    }
    return (
      <a
        key={i}
        href={part.url}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(e) => {
          e.stopPropagation();
          // Group invite links open the join card here instead of the browser, and chat links
          // the chat with that person.
          const code = inviteCodeOf(part.url);
          const chat = !code && chatLinkOf(part.url);
          if (code) {
            e.preventDefault();
            useUI.getState().setJoinCode(code);
          } else if (chat) {
            e.preventDefault();
            useChat.getState().openChatLink(chat).catch((err) => toast(err.message, 'error'));
          }
        }}
      >
        {part.url}
      </a>
    );
  });
}

function ReplyQuote({ reply: quoted, conv, me, onClick }) {
  // An encrypted original: what it said is only known on this device.
  const inner = quoted.e2ee && contentOf(quoted.id);
  const reply = inner
    ? { ...quoted, type: inner.type, text: inner.text || '', mediaName: inner.media?.name, mediaUrl: inner.type === 'image' && !inner.viewOnce ? inner.media?.url : undefined }
    : quoted;
  const author = reply.sender === me ? 'You' : conv.participants.find((p) => p.id === reply.sender)?.name || 'Someone';
  const label = reply.deletedForEveryone
    ? 'This message was deleted'
    : plainMentions(reply.text || (reply.e2ee && !inner ? '🔒 Message' : ''), conv, me) || { image: '📷 Photo', video: '🎥 Video', voice: '🎤 Voice message', audio: '🎵 Audio', file: `📄 ${reply.mediaName || 'Document'}`, contact: cardsSummary(cardsOf(inner)) }[reply.type] || '';
  return (
    <button className="reply-quote" onClick={onClick}>
      <span className="reply-body">
        <strong>{author}</strong>
        <span>{label}</span>
      </span>
      {reply.mediaUrl && <ReplyThumb url={reply.mediaUrl} />}
    </button>
  );
}

function ReplyThumb({ url }) {
  const { src } = useMediaSrc(url);
  return src ? <img src={src} alt="" /> : null;
}

/** Shown when a photo/video/voice note was never downloaded and we're offline. */
function MissingMedia({ type }) {
  const label = { image: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio' }[type] || 'File';
  return (
    <div className={`media-missing ${type}`}>
      <CloudOff size={22} />
      <span>{label} not downloaded. Connect to view it.</span>
    </div>
  );
}

/** A photo/video/file that's still being sent: "Photo on its way…" in its place. */
function IncomingMedia({ msg }) {
  // Normally its arrival comes straight in; if this device missed it (connection coming back,
  // server waking up), it's asked for again while it's on screen.
  useEffect(() => {
    const timer = setInterval(() => useChat.getState().refreshMessage(msg.conversationId, msg.id), 20000);
    return () => clearInterval(timer);
  }, [msg.conversationId, msg.id]);
  const label = { image: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio', file: msg.media?.name || 'Document' }[msg.type] || 'File';
  if ((msg.type === 'image' || msg.type === 'video') && msg.media) {
    // Like WhatsApp: its blurry preview, with a spinning circle until it has been sent.
    return (
      <MediaPlaceholder media={msg.media} type={msg.type} className="media-incoming">
        <RingOverlay value={null} label={msg.media.size ? formatBytes(msg.media.size) : null} title={`${label} on its way`} />
      </MediaPlaceholder>
    );
  }
  return (
    <div className={`media-missing media-incoming ${msg.type}`}>
      <ProgressRing value={0} />
      <span>
        {label} on its way…
        {msg.media?.size ? ` · ${formatBytes(msg.media.size)}` : ''}
      </span>
    </div>
  );
}

/** A ring that fills as a download progresses (spins while the size isn't known yet). */
function ProgressRing({ value, size = 36 }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  const known = value > 0;
  return (
    <svg className={`progress-ring ${known ? '' : 'spin'}`} width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
      <circle cx="18" cy="18" r={r} className="track" />
      <circle cx="18" cy="18" r={r} className="bar" strokeDasharray={c} strokeDashoffset={known ? c * (1 - value) : c * 0.75} />
    </svg>
  );
}

const clampRatio = (r) => Math.min(1.9, Math.max(0.6, r));
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/**
 * A photo/video that isn't here yet: the shape of the real one, with its blurry preview (sent
 * inside the message) behind whatever is on top (download / progress circle).
 */
function MediaPlaceholder({ media, type, className = '', children }) {
  const ratio = media.width && media.height ? clampRatio(media.width / media.height) : type === 'video' ? 16 / 9 : 4 / 3;
  return (
    <div className={`media-card ${type} ${media.thumb ? 'has-thumb' : ''} ${className}`} style={{ aspectRatio: ratio }}>
      {media.thumb && <img className="media-card-blur" src={media.thumb} alt="" />}
      {type === 'video' && (
        <span className="media-card-meta">
          <Video size={14} />
          {media.duration ? clock(media.duration) : ''}
        </span>
      )}
      {children}
    </div>
  );
}

/**
 * The round control in the middle of a photo/video, like WhatsApp: a circle that fills while it
 * uploads/downloads (spins while it's waiting), with what tapping it does in the middle
 * (stop, download, retry), and the size underneath.
 */
function RingOverlay({ value, icon, label, title, onClick }) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <span className="ring-overlay">
      <Tag
        {...(onClick && { type: 'button' })}
        className="ring-disc"
        aria-label={title}
        title={title}
        onClick={
          onClick &&
          ((e) => {
            e.stopPropagation();
            onClick();
          })
        }
      >
        {value !== undefined && <ProgressRing value={value} size={56} />}
        {icon && <span className="ring-icon">{icon}</span>}
      </Tag>
      {label && <span className="ring-label">{label}</span>}
    </span>
  );
}

/** "Downloading 42% · 1.2 MB of 3 MB" */
function downloadLabel(fraction, size) {
  if (fraction == null) return 'Downloading…';
  const pct = `${Math.round(fraction * 100)}%`;
  return size ? `${pct} · ${formatBytes(Math.round(fraction * size))} of ${formatBytes(size)}` : `Downloading ${pct}`;
}

/** Media not covered by the auto-download rules: tap to download (shows the size, then progress). */
function DownloadPrompt({ type, size, url, downloading, onDownload }) {
  const label = { image: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio' }[type] || 'File';
  const fraction = useDownloadProgress(url, size);
  const busy = downloading || fraction != null;
  return (
    <button
      type="button"
      className={`media-missing media-download ${type}`}
      onClick={(e) => {
        e.stopPropagation();
        onDownload();
      }}
      disabled={busy}
    >
      {busy ? <ProgressRing value={fraction} /> : <CloudDownload size={24} />}
      <span>{busy ? downloadLabel(fraction, size) : `Download ${label.toLowerCase()}${size ? ` · ${formatBytes(size)}` : ''}`}</span>
    </button>
  );
}

/** A photo/video/voice note being downloaded automatically: its progress. */
function MediaLoading({ type, url, size }) {
  const fraction = useDownloadProgress(url, size);
  return (
    <div className={`media-loading ${type}`}>
      {fraction != null && (
        <span className="media-loading-progress">
          <ProgressRing value={fraction} />
          {fraction > 0 && <span>{Math.round(fraction * 100)}%</span>}
        </span>
      )}
    </div>
  );
}

function Media({ msg }) {
  const uploading = (msg.pending || msg.needsUpload) && msg.progress != null && msg.progress < 1 && msg.status !== 'failed';
  // Someone else's file still on its way (its place is kept in the chat until it arrives).
  if (msg.uploading && !msg.needsUpload) return <IncomingMedia msg={msg} />;
  // Documents download only when opened (or by auto-download / "Save chat for offline").
  if (msg.type === 'file') return <DocumentCard media={msg.media} uploadingProgress={uploading ? msg.progress : null} />;
  return <VisualMedia msg={msg} uploading={uploading} />;
}

function VisualMedia({ msg, uploading }) {
  const openViewer = useUI((s) => s.openViewer);
  const rules = useUI((s) => s.autoDownloadRules);
  const connection = useConnectionKind();
  const { media } = msg;
  // Stored copy when available (works offline); otherwise follow the auto-download rules.
  const auto = (rules[connection] || []).includes(mediaKind(msg.type));
  const { src, missing, needsDownload, fetching, downloading, download } = useMediaSrc(media.url, { auto });
  const { poster, checked: posterChecked } = useVideoPoster(msg.type === 'video' ? media.url : null);
  const fraction = useDownloadProgress(media.url, media.size);
  const captured = useRef(false);
  const visual = msg.type === 'image' || msg.type === 'video';

  // Mine, still being sent: the circle fills as it uploads (X stops it; ↻ if it failed).
  const sending = visual && (msg.pending || msg.needsUpload);
  const failed = sending && msg.status === 'failed';
  const sendOverlay = !sending ? null : failed ? (
    <RingOverlay icon={<RotateCw size={22} />} label="Tap to retry" title="Retry sending" onClick={() => useChat.getState().deliver(msg)} />
  ) : (
    <RingOverlay
      value={uploading && msg.progress > 0 ? msg.progress : null}
      icon={<X size={22} />}
      label={uploading && msg.progress > 0 ? `${Math.round(msg.progress * 100)}%` : media.size ? formatBytes(media.size) : null}
      title="Stop sending"
      onClick={() => useChat.getState().deleteMessage(msg, false)}
    />
  );
  const startDownload = () => download().then((ok) => ok || toast('Download failed. Check your connection.', 'error'));

  // A video seen before: its saved first frame, at once (the video itself opens in the viewer).
  if (msg.type === 'video' && poster && !missing && !needsDownload) {
    const Wrap = sending ? 'div' : 'button';
    return (
      <Wrap className="media-thumb video-thumb" {...(!sending && { onClick: () => openViewer({ url: media.url, type: 'video', name: media.name }) })}>
        <img src={poster} alt={media.name || 'Video'} />
        {sendOverlay || (
          <span className="play-badge">
            <Play size={26} fill="currentColor" />
          </span>
        )}
      </Wrap>
    );
  }
  // Photos/videos not here yet (like WhatsApp): the blurry preview with the round control.
  if (visual && !sending && (missing || needsDownload || !src)) {
    const busy = downloading || fraction != null || fetching;
    let overlay = null;
    if (missing) overlay = <RingOverlay icon={<CloudOff size={22} />} label="Connect to download" title="Not downloaded" />;
    else if (busy) overlay = <RingOverlay value={fraction} icon={<X size={22} />} label={media.size ? formatBytes(media.size) : null} title="Stop download" onClick={() => cancelDownload(media.url)} />;
    else if (needsDownload) overlay = <RingOverlay icon={<ArrowDown size={24} />} label={media.size ? formatBytes(media.size) : 'Download'} title={`Download ${msg.type === 'video' ? 'video' : 'photo'}`} onClick={startDownload} />;
    // (else: being read from the phone's storage, a moment: just the preview)
    return (
      <MediaPlaceholder media={media} type={msg.type} className={needsDownload && !busy ? 'tap' : ''}>
        {overlay}
      </MediaPlaceholder>
    );
  }
  if (missing) return <MissingMedia type={msg.type} />;
  if (needsDownload) {
    return (
      <DownloadPrompt
        type={msg.type}
        size={media.size}
        url={media.url}
        downloading={downloading}
        onDownload={() => download().then((ok) => ok || toast('Download failed. Check your connection.', 'error'))}
      />
    );
  }
  if (!src || (msg.type === 'video' && !posterChecked)) return <MediaLoading type={msg.type} url={media.url} size={media.size} />;

  if (msg.type === 'image') {
    const Wrap = sending ? 'div' : 'button';
    return (
      <Wrap className="media-thumb" {...(!sending && { onClick: () => openViewer({ url: media.url, type: 'image', name: media.name }) })}>
        <img src={src} alt={media.name || 'Photo'} loading="lazy" />
        {sendOverlay}
      </Wrap>
    );
  }
  if (msg.type === 'video') {
    const Wrap = sending ? 'div' : 'button';
    return (
      <Wrap className="media-thumb" {...(!sending && { onClick: () => openViewer({ url: media.url, type: 'video', name: media.name }) })}>
        <video
          src={`${src}#t=0.1`}
          // (A copy on the phone: its first frame is loaded, so there's a picture, not a blank box.)
          preload={src.startsWith('blob:') ? 'auto' : 'metadata'}
          muted
          playsInline
          onLoadedData={(e) => {
            // First time it's shown: keep this frame, so next time the chat shows a picture.
            const video = e.currentTarget;
            if (captured.current) return;
            captured.current = true;
            let done = false;
            const grab = () => !done && (done = true) && capturePoster(media.url, video);
            video.requestVideoFrameCallback?.(grab); // when the frame is on screen
            setTimeout(grab, 700); // (or a little later, if that never comes for a paused video)
          }}
        />
        {sendOverlay || (
          <span className="play-badge">
            <Play size={26} fill="currentColor" />
          </span>
        )}
      </Wrap>
    );
  }
  if (msg.type === 'voice') return <VoicePlayer src={src} duration={media.duration} progress={uploading ? msg.progress : null} />;
  return <audio className="audio-player" src={src} controls preload="metadata" />;
}

/**
 * Tap to open in the phone's document app, from the saved copy (works offline). The download
 * arrow shows only until it's saved on this device.
 */
function DocumentCard({ media, uploadingProgress }) {
  const [opening, setOpening] = useState(false);
  const stored = useIsStored(media.url);
  // (Downloading: opened here, or by auto-download / "Save chat for offline".)
  const fraction = useDownloadProgress(stored ? null : media.url, media.size);
  async function open(e) {
    e.stopPropagation();
    if (opening) return;
    setOpening(true);
    try {
      await openDocument(media);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setOpening(false);
    }
  }
  const ext = (media.name?.split('.').pop() || 'file').toUpperCase();
  const apk = ext === 'APK';
  return (
    <button type="button" className="file-card" onClick={open}>
      {apk ? <Smartphone size={30} /> : <FileText size={30} />}
      <span className="file-info">
        <span className="file-name">{media.name || 'Document'}</span>
        <span className="file-meta">
          {uploadingProgress != null
            ? `Uploading ${Math.round(uploadingProgress * 100)}%`
            : fraction != null
              ? downloadLabel(fraction, media.size)
              : opening
                ? stored
                  ? 'Opening…'
                  : 'Downloading…'
                : `${formatBytes(media.size)} · ${apk ? 'Android app' : ext}`}
        </span>
        {fraction != null && (
          <span className="file-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
            <span style={{ width: `${Math.max(3, fraction * 100)}%` }} />
          </span>
        )}
      </span>
      {!stored && uploadingProgress == null &&
        (fraction != null || opening ? <ProgressRing value={fraction} size={24} /> : <Download size={18} aria-label="Not downloaded" />)}
    </button>
  );
}

/** Who reacted with what, like WhatsApp's sheet: "All 3 · 👍 2 · ❤️ 1"; tap yours to remove it. */
function ReactionDetails({ reactions, me, conv, onRemove, onClose }) {
  const [tab, setTab] = useState('all');
  const counts = reactions.reduce((acc, r) => ({ ...acc, [r.emoji]: (acc[r.emoji] || 0) + 1 }), {});
  const shown = (tab === 'all' ? reactions : reactions.filter((r) => r.emoji === tab))
    .slice()
    .sort((a, b) => (a.user === me ? -1 : b.user === me ? 1 : 0));
  const person = (id) => (id === me ? null : conv.participants.find((p) => p.id === id));
  return (
    <Modal title="Reactions" onClose={onClose} className="reaction-details">
      <div className="reaction-tabs">
        <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
          All {reactions.length}
        </button>
        {Object.entries(counts).map(([emoji, n]) => (
          <button key={emoji} className={tab === emoji ? 'active' : ''} onClick={() => setTab(emoji)}>
            {emoji} {n}
          </button>
        ))}
      </div>
      {shown.map((r) => {
        const p = person(r.user);
        const mine = r.user === me;
        return (
          <button key={r.user} className="reaction-person" disabled={!mine} onClick={() => mine && onRemove()}>
            <Avatar name={mine ? 'You' : p?.name} url={mine ? useAuth.getState().user?.avatarUrl : p?.avatarUrl} size={40} />
            <span className="person-info">
              <span className="person-name">{mine ? 'You' : p?.name || 'Someone'}</span>
              {mine && <span className="person-sub">Tap to remove</span>}
            </span>
            <span className="reaction-emoji">{r.emoji}</span>
          </button>
        );
      })}
    </Modal>
  );
}

function Reactions({ reactions, me, onRemove, conv }) {
  const [open, setOpen] = useState(false);
  const groups = reactions.reduce((acc, r) => {
    (acc[r.emoji] ||= []).push(r.user);
    return acc;
  }, {});
  const entries = Object.entries(groups);
  if (!entries.length) return null;
  const mine = reactions.some((r) => r.user === me);
  return (
    <>
      <button className={`reactions ${mine ? 'mine' : ''}`} onClick={() => setOpen(true)} aria-label="See reactions">
        {entries.map(([emoji]) => (
          <span key={emoji} className="reaction">
            {emoji}
          </span>
        ))}
        {reactions.length > 1 && <span className="reaction-count">{reactions.length}</span>}
      </button>
      {open && (
        <ReactionDetails
          reactions={reactions}
          me={me}
          conv={conv}
          onRemove={() => {
            onRemove();
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** A call in the chat ("Missed voice call", "Video call · 2:31"); tap to call back. */
function CallBubble({ msg, conv, me }) {
  const { menu, open, close, longPress } = useContextMenu();
  const { title, detail, missed, outgoing } = callSummary(msg, me);
  const peer = peerOf(conv, me);
  const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming;
  const group = conv.type === 'group';
  const canCall = !!peer || group;
  const callBack = () =>
    group ? useGroupCall.getState().join(conv.id, msg.call.kind) : peer && useCall.getState().startCall(conv.id, peer, msg.call.kind);
  return (
    <div
      className={`msg-row ${outgoing ? 'out' : 'in'}`}
      data-mid={msg.id}
      onContextMenu={open}
      onClickCapture={longPress.onClickCapture}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      <div className="msg-stack">
        <button type="button" className={`bubble call-bubble ${missed ? 'missed' : ''}`} onClick={callBack} disabled={!canCall}>
          <span className="call-icon">
            <Icon size={18} />
          </span>
          <span className="call-text">
            <span className="call-title">{title}</span>
            <span className="call-detail">
              {msg.call.kind === 'video' ? <Video size={12} /> : <Phone size={12} />}
              {detail ? `${detail} · ` : ''}
              {formatTime(msg.createdAt)}
            </span>
          </span>
        </button>
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={close}
          items={[
            canCall && { label: msg.call.kind === 'video' ? 'Video call' : 'Voice call', icon: msg.call.kind === 'video' ? Video : Phone, onClick: callBack },
            { label: 'Delete for me', icon: Trash2, danger: true, onClick: () => useChat.getState().deleteMessage(msg, false) },
          ]}
        />
      )}
    </div>
  );
}

/**
 * A payment record (server-made, not end-to-end encrypted: PRV-02/03). It can't be edited or
 * deleted for everyone; tapping it opens the wallet.
 */
function PaymentBubble({ msg, me }) {
  const { menu, open, close, longPress } = useContextMenu();
  const p = msg.payment || {};
  const outgoing = p.from === me;
  const amount = `KES ${Number(p.amount || 0).toLocaleString('en-KE')}`;
  return (
    <div
      className={`msg-row ${outgoing ? 'out' : 'in'}`}
      data-mid={msg.id}
      onContextMenu={open}
      onClickCapture={longPress.onClickCapture}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      <div className="msg-stack">
        <button type="button" className="bubble payment-bubble" onClick={() => useUI.getState().openPanel('wallet')}>
          <span className="payment-kind">{outgoing ? 'You sent' : 'You received'}</span>
          <span className="payment-amount">{amount}</span>
          {p.note && <span className="payment-note">“{p.note}”</span>}
          <span className="payment-meta">
            <CheckCircle2 size={12} /> Completed · free · {formatTime(msg.createdAt)}
          </span>
          <span className="payment-record" title="Payment records are not end-to-end encrypted, so money can be accounted for and disputes resolved">
            <LockOpen size={11} /> Payment record
          </span>
        </button>
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={close}
          items={[
            { label: 'Open wallet', icon: Wallet, onClick: () => useUI.getState().openPanel('wallet') },
            { label: 'Delete for me', icon: Trash2, danger: true, onClick: () => useChat.getState().deleteMessage(msg, false) },
          ]}
        />
      )}
    </div>
  );
}

const E2EE_LABELS = {
  before: 'Sent before this device was linked',
  failed: 'This message can’t be shown on this device',
  own: 'Sent from this device, but its copy here was lost',
};

/** An encrypted message this device hasn't (or can't have) decrypted. */
function E2eeWaiting({ state }) {
  return (
    <span className="e2ee-waiting">
      <Lock size={13} /> {E2EE_LABELS[state] || 'Waiting for this message. This may take a while.'}
    </span>
  );
}

const LONG_TEXT = 500;

/** Long messages show the first part with "Read more", like WhatsApp. */
function LongText({ text, conv, me }) {
  const [expanded, setExpanded] = useState(false);
  if (text.length <= LONG_TEXT || expanded) return <RichText text={text} conv={conv} me={me} />;
  // Cut at a word boundary so a link or phone number isn't split in half.
  const cut = text.lastIndexOf(' ', LONG_TEXT);
  return (
    <>
      <RichText text={text.slice(0, cut > LONG_TEXT * 0.6 ? cut : LONG_TEXT)} conv={conv} me={me} />
      …{' '}
      <button
        type="button"
        className="read-more"
        onClick={(e) => {
          e.stopPropagation();
          setExpanded(true);
        }}
      >
        Read more
      </button>
    </>
  );
}

function MessageBubble({ msg, conv, me, grouped, flash }) {
  const { menu, open, close, longPress } = useContextMenu();
  const [picker, setPicker] = useState(null); // 'quick' | 'full'
  const [info, setInfo] = useState(false);
  const swipe = useRef({ x: 0, dx: 0 });
  const [dx, setDx] = useState(0);
  const chat = useChat.getState();
  const setForwarding = useUI((s) => s.setForwarding);
  // Selecting messages (copy several): this chat's selection, if any.
  const selection = useChat((s) => (s.selection?.convId === conv.id ? s.selection : null));

  if (msg.type === 'system') {
    return (
      <div className="system-pill" data-mid={msg.id}>
        {msg.text}
      </div>
    );
  }
  if (isCallMessage(msg)) return <CallBubble msg={msg} conv={conv} me={me} />;
  if (msg.type === 'payment' && msg.payment?.kind === 'group' && !msg.deletedForEveryone) return <GroupFinanceCard msg={msg} conversationId={conv.id} />;
  if (msg.type === 'payment' && msg.payment && !msg.deletedForEveryone) return <PaymentBubble msg={msg} me={me} />;

  const mine = msg.sender === me;
  const status = messageStatus(msg, conv, me);
  const sender = !mine && conv.type === 'group' ? conv.participants.find((p) => p.id === msg.sender) : null;
  const deleted = msg.deletedForEveryone;
  const isAdmin = conv.type === 'group' && conv.me?.role === 'admin';
  const age = Date.now() - Date.parse(msg.createdAt);
  const emojiOnly = msg.type === 'text' && !deleted && msg.text.length <= 12 && EMOJI_ONLY.test(msg.text);
  const hasMedia = !deleted && msg.media;
  const special = msg.viewOnce || msg.type === 'poll'; // not forwarded, no thumbnails
  const pinned = !!conv.pinned?.some((p) => p.messageId === msg.id);

  const reply = () => chat.setComposer(conv.id, { replyTo: msg, editing: null });
  const react = (emoji) => chat.react(msg, emoji);

  const menuItems = msg.pending || msg.needsUpload
    ? [
        msg.status === 'failed' && { label: 'Retry', icon: RotateCw, onClick: () => chat.deliver(msg) },
        { label: 'Delete', icon: Trash2, danger: true, onClick: () => chat.deleteMessage(msg, false) },
      ]
    : deleted
      ? [{ label: 'Delete for me', icon: Trash2, danger: true, onClick: () => chat.deleteMessage(msg, false) }]
      : [
          { label: 'Reply', icon: Reply, onClick: reply },
          sender && { label: 'Reply privately', icon: MessageCircle, onClick: () => chat.replyPrivately(msg).catch((e) => toast(e.message, 'error')) },
          { label: 'React', icon: SmilePlus, onClick: () => setPicker('full') },
          msg.text && {
            label: 'Copy',
            icon: Copy,
            onClick: () => navigator.clipboard?.writeText(plainMentions(msg.text, conv, me)).then(() => toast('Copied'), () => toast('Could not copy')),
          },
          // (A file still on its way can't be passed on yet.)
          !special && !msg.uploading && { label: 'Forward', icon: Forward, onClick: () => setForwarding(msg) },
          !special && hasMedia && !msg.uploading && { label: 'Share', icon: Share2, onClick: () => shareMedia(msg, conv, me) },
          { label: msg.starred ? 'Unstar' : 'Star', icon: msg.starred ? StarOff : Star, onClick: () => chat.toggleStar(msg) },
          canSendIn(conv, me) && !conv.me?.blocked && {
            label: pinned ? 'Unpin' : 'Pin',
            icon: pinned ? PinOff : Pin,
            onClick: () => chat.pinMessage(msg, !pinned),
          },
          mine && msg.type === 'text' && age < EDIT_WINDOW_MS && msg.e2ee && msg.e2eeState === 'ok' && {
            label: 'Edit',
            icon: Pencil,
            onClick: () => chat.setComposer(conv.id, { editing: msg, replyTo: null }),
          },
          mine && { label: 'Message info', icon: Info, onClick: () => setInfo(true) },
          { label: 'Select', icon: CheckSquare, onClick: () => chat.startSelection(msg) },
          { label: 'Delete for me', icon: Trash2, danger: true, onClick: () => chat.deleteMessage(msg, false) },
          ((mine && age < DELETE_WINDOW_MS) || isAdmin) && {
            label: 'Delete for everyone',
            icon: Trash2,
            danger: true,
            onClick: () => window.confirm('Delete this message for everyone?') && chat.deleteMessage(msg, true),
          },
        ];

  // Swipe right to reply (touch).
  const touch = {
    onTouchStart: (e) => {
      swipe.current = { x: e.touches[0].clientX, dx: 0 };
      longPress.onTouchStart(e);
    },
    onTouchMove: (e) => {
      longPress.onTouchMove();
      const d = Math.max(0, Math.min(90, e.touches[0].clientX - swipe.current.x));
      swipe.current.dx = d;
      if (d > 8 && !deleted && !msg.pending) setDx(d);
    },
    onTouchEnd: () => {
      longPress.onTouchEnd();
      if (swipe.current.dx > 60 && !deleted && !msg.pending) {
        navigator.vibrate?.(10);
        reply();
      }
      setDx(0);
    },
  };

  const selecting = !!selection && !msg.pending;
  const selected = selecting && selection.ids.includes(msg.id);

  return (
    <div
      className={`msg-row ${mine ? 'out' : 'in'} ${grouped ? 'grouped' : ''} ${flash ? 'flash' : ''} ${selecting ? 'selecting' : ''} ${selected ? 'selected' : ''}`}
      data-mid={msg.id}
      onContextMenu={selecting ? (e) => e.preventDefault() : open}
      onClickCapture={(e) => {
        if (selecting) {
          // While selecting, a tap (anywhere on the row) selects or unselects the message.
          e.preventDefault();
          e.stopPropagation();
          chat.toggleSelected(msg);
          return;
        }
        longPress.onClickCapture(e);
      }}
      {...(selecting ? {} : touch)}
    >
      {selecting && (
        <span className={`msg-check ${selected ? 'on' : ''}`} role="checkbox" aria-checked={selected} aria-label="Select message" />
      )}
      {!mine && conv.type === 'group' && (
        // The sender's photo beside the first of their messages in a row, as on WhatsApp.
        <span className="msg-avatar">
          {!grouped && sender && (
            <Avatar
              name={sender.name}
              url={sender.avatarUrl}
              size={30}
              onClick={(e) => {
                e.stopPropagation();
                openProfile(sender.id);
              }}
            />
          )}
        </span>
      )}
      <div className="msg-stack" style={dx ? { transform: `translateX(${dx}px)` } : undefined}>
        <div
          className={`bubble ${emojiOnly ? 'emoji-only' : ''} ${hasMedia && !special && !msg.text && msg.type !== 'file' && msg.type !== 'voice' ? 'media-only' : ''} ${msg.type === 'poll' ? 'poll-bubble' : ''} ${msg.type === 'contact' && !deleted ? 'contact-bubble' : ''}`}
        >
          {!grouped && sender && <div className="sender-name" style={{ color: `hsl(${[...sender.id].reduce((a, c) => a + c.charCodeAt(0), 0) % 360} 60% 45%)` }}>{sender.name}{sender.official && <OfficialBadge size={13} />}</div>}
          {msg.forwarded && !deleted && (
            <div className="forwarded">
              <Forward size={13} /> Forwarded
            </div>
          )}
          {msg.replyTo && !deleted && (
            <ReplyQuote reply={msg.replyTo} conv={conv} me={me} onClick={() => chat.jumpTo(conv.id, msg.replyTo.id)} />
          )}
          {msg.quoteRef && !deleted && (
            // A private reply to a message in a group: tap it to see that message there.
            <button
              className="reply-quote"
              onClick={() => {
                const target = useChat.getState().conversations[msg.quoteRef.conversationId];
                if (!target) return toast('You’re no longer in that group');
                useChat.getState().openConversation(msg.quoteRef.conversationId);
                setTimeout(() => useChat.getState().jumpTo(msg.quoteRef.conversationId, msg.quoteRef.messageId), 300);
                return undefined;
              }}
            >
              <span className="reply-body">
                <strong>
                  {msg.quoteRef.sender === me ? 'You' : msg.quoteRef.senderName} · {msg.quoteRef.chat}
                </strong>
                <span>{msg.quoteRef.preview}</span>
              </span>
            </button>
          )}
          {msg.statusRef && !deleted && (
            // A reply to a status update (WhatsApp shows the update it answers): tap it to see it.
            <button className="reply-quote status-quote" onClick={() => openStatusFromRef(msg.statusRef, me)}>
              <span className="reply-body">
                <strong>{msg.statusRef.owner === me ? 'You' : conv.participants.find((p) => p.id === msg.statusRef.owner)?.name || 'Someone'} · Status</strong>
                <span>{msg.statusRef.preview}</span>
              </span>
              {msg.statusRef.kind === 'text' && msg.statusRef.bg && <span className="status-quote-swatch" style={{ background: msg.statusRef.bg }} />}
            </button>
          )}
          {deleted ? (
            <span className="deleted-text">
              <Ban size={15} /> {mine ? 'You deleted this message' : 'This message was deleted'}
            </span>
          ) : (
            <>
              {msg.viewOnce ? <ViewOnceBody msg={msg} conv={conv} me={me} /> : hasMedia && <Media msg={msg} />}
              {msg.poll && <PollBody msg={msg} conv={conv} me={me} />}
              {msg.type === 'contact' && <ContactCards cards={cardsOf(msg)} />}
              {msg.e2ee && !msg.text && msg.e2eeState !== 'ok' && <E2eeWaiting state={msg.e2eeState} />}
              {msg.text && (
                <span className="text">
                  <LongText text={msg.text} conv={conv} me={me} />
                </span>
              )}
            </>
          )}
          <span className="meta">
            {pinned && <Pin size={11} aria-label="Pinned" />}
            {msg.starred && <Star size={11} fill="currentColor" />}
            {(msg.editedAt || (mine && msg.editedBeforeSendAt)) && !deleted && (
              <span className="edited" title={!msg.editedAt ? 'You edited this scheduled message before it was sent. Only you see this.' : undefined}>
                edited
              </span>
            )}
            <span>{formatTime(msg.createdAt)}</span>
            {mine && !deleted && <Ticks status={status} />}
          </span>
          {!deleted && (
            <div className="bubble-actions">
              {!msg.pending && (
                <button className="bubble-btn" onClick={() => setPicker(picker ? null : 'quick')} aria-label="React">
                  <SmilePlus size={16} />
                </button>
              )}
              <button className="bubble-btn" onClick={open} aria-label="Message options">
                <ChevronDown size={18} />
              </button>
            </div>
          )}
        </div>
        {msg.status === 'failed' && (
          <button className="retry" onClick={() => chat.deliver(msg)}>
            <RotateCw size={13} /> Not sent. Tap to retry
          </button>
        )}
        <Reactions reactions={msg.reactions || []} me={me} conv={conv} onRemove={() => chat.react(msg, null)} />
        {picker === 'quick' && (
          <div className="quick-reactions" onMouseLeave={() => setPicker(null)}>
            {QUICK_REACTIONS.map((e) => (
              <button
                key={e}
                onClick={() => {
                  react(e);
                  setPicker(null);
                }}
              >
                {e}
              </button>
            ))}
            <button className="more" onClick={() => setPicker('full')} aria-label="More reactions">
              +
            </button>
          </div>
        )}
        {picker === 'full' && (
          <div className="reaction-picker">
            <EmojiPicker
              onPick={(e) => {
                react(e);
                setPicker(null);
              }}
              onClose={() => setPicker(null)}
            />
          </div>
        )}
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={close}
          header={
            !msg.pending && !deleted ? (
              <div className="menu-reactions">
                {QUICK_REACTIONS.map((e) => (
                  <button
                    key={e}
                    onClick={() => {
                      react(e);
                      close();
                    }}
                  >
                    {e}
                  </button>
                ))}
              </div>
            ) : null
          }
        />
      )}
      {info && <MessageInfo msg={msg} conv={conv} me={me} onClose={() => setInfo(false)} />}
    </div>
  );
}

export default memo(MessageBubble);
