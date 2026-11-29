import { useEffect, useState } from 'react';
import { Check, ChevronRight, Copy, LogOut, Pencil, Share2 } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { chatLink } from '../../lib/chatLinks.js';
import SidePanel from './SidePanel.jsx';
import AvatarPicker from '../common/AvatarPicker.jsx';
import UsernameInput from '../common/UsernameInput.jsx';
import { api } from '../../lib/api.js';
import { formatBytes } from '../../lib/format.js';
import { clearDownloadedMedia, mediaUsage } from '../../lib/localdb.js';
import { requestNotificationPermission } from '../../lib/notify.js';
import { FREQUENCIES, backUpNow, backupAvailable, backupState, prepareBackup, setBackupFrequency } from '../../lib/googleBackup.js';
import Modal from '../common/Modal.jsx';
import { pickAndImportChats } from '../common/importChats.js';
import { useChat } from '../../store/chat.js';
import { restoreChats } from './RestoreOffer.jsx';
import { useAuth } from '../../store/auth.js';
import { MEDIA_KINDS, WALLPAPERS, toast, useUI } from '../../store/ui.js';

function EditableField({ label, value, maxLength, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  async function save() {
    if (draft.trim() && draft !== value) await onSave(draft.trim());
    setEditing(false);
  }

  return (
    <div className="editable">
      <span className="editable-label">{label}</span>
      {editing ? (
        <div className="editable-row">
          <input
            autoFocus
            maxLength={maxLength}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
          <span className="counter">{maxLength - draft.length}</span>
          <button className="icon-btn" onClick={save} aria-label="Save">
            <Check size={20} />
          </button>
        </div>
      ) : (
        <div className="editable-row">
          <span className="editable-value">{value}</span>
          <button
            className="icon-btn"
            onClick={() => {
              setDraft(value);
              setEditing(true);
            }}
            aria-label={`Edit ${label}`}
          >
            <Pencil size={18} />
          </button>
        </div>
      )}
    </div>
  );
}

/** Username: set or change it (the new one must follow the rules and be free). */
function UsernameField({ value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || '');
  const [ok, setOk] = useState(true);

  async function save() {
    if (!ok || !draft) return;
    if (draft !== value && !(await onSave(draft))) return;
    setEditing(false);
  }

  if (!editing) {
    return (
      <div className="editable">
        <span className="editable-label">Username</span>
        <div className="editable-row">
          <span className={`editable-value ${value ? '' : 'muted'}`}>{value ? `@${value}` : 'Not set: people see your phone number'}</span>
          <button
            className="icon-btn"
            onClick={() => {
              setDraft(value || '');
              setEditing(true);
            }}
            aria-label={value ? 'Edit username' : 'Add username'}
          >
            <Pencil size={18} />
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="editable">
      <span className="editable-label">Username</span>
      <div className="editable-row">
        <UsernameInput value={draft} current={value || ''} onChange={setDraft} onValid={setOk} autoFocus />
        <button className="icon-btn" onClick={save} disabled={!ok || !draft} aria-label="Save username">
          <Check size={20} />
        </button>
      </div>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange, disabled }) {
  return (
    <label className={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

// When a kind of media downloads by itself (like WhatsApp): never, on Wi-Fi, on mobile data, or both.
const DOWNLOAD_WHEN = [
  { id: 'never', label: 'Never', wifi: false, cellular: false },
  { id: 'wifi', label: 'Wi-Fi', wifi: true, cellular: false },
  { id: 'cellular', label: 'Mobile data', wifi: false, cellular: true },
  { id: 'both', label: 'Both', wifi: true, cellular: true },
];

/** Auto-download, one row per kind of media: Never / Wi-Fi / Mobile data / Both. */
function AutoDownloadSettings({ rules, onChange }) {
  const whenOf = (id) => {
    const wifi = rules.wifi.includes(id);
    const cellular = rules.cellular.includes(id);
    return DOWNLOAD_WHEN.find((w) => w.wifi === wifi && w.cellular === cellular).id;
  };
  const set = (id, when) => {
    const w = DOWNLOAD_WHEN.find((x) => x.id === when);
    const put = (list, on) => (on ? [...new Set([...list, id])] : list.filter((k) => k !== id));
    onChange({ ...rules, wifi: put(rules.wifi, w.wifi), cellular: put(rules.cellular, w.cellular) });
  };
  return (
    <>
      {MEDIA_KINDS.map((k) => (
        <div key={k.id} className="auto-download">
          <span className="auto-download-label" id={`auto-${k.id}`}>
            {k.label}
            <small>
              {{ never: 'Only when you tap to download', wifi: 'Automatically on Wi-Fi', cellular: 'Automatically on mobile data', both: 'Automatically on Wi-Fi and mobile data' }[whenOf(k.id)]}
            </small>
          </span>
          <div className="segmented download-when" role="radiogroup" aria-labelledby={`auto-${k.id}`}>
            {DOWNLOAD_WHEN.map((w) => (
              <button
                key={w.id}
                type="button"
                role="radio"
                aria-checked={whenOf(k.id) === w.id}
                className={whenOf(k.id) === w.id ? 'active' : ''}
                onClick={() => set(k.id, w.id)}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}


/** Space used by downloaded media, with a button to free it. */
function StorageRow() {
  const [usage, setUsage] = useState(null);
  const refresh = () => mediaUsage().then(setUsage).catch(() => setUsage({ bytes: 0, files: 0 }));
  useEffect(() => {
    refresh();
  }, []);

  async function clear() {
    if (!window.confirm('Remove downloaded photos, videos, voice notes and documents from this device? Messages stay, and media downloads again when you open it online.')) return;
    await clearDownloadedMedia();
    refresh();
    toast('Downloaded media removed');
  }

  return (
    <div className="settings-group">
      <div className="editable">
        <span className="editable-label">Downloaded media on this device</span>
        <span className="editable-value">
          {usage ? `${formatBytes(usage.bytes)} · ${usage.files} file${usage.files === 1 ? '' : 's'}` : 'Calculating…'}
        </span>
      </div>
      <button className="btn btn-ghost" onClick={clear} disabled={!usage?.files}>
        Clear downloaded media
      </button>
    </div>
  );
}

/**
 * My chat link (like wa.me): people who open it land in a chat with me, with the message I
 * chose typed in. Opens ChatApp directly on Android, or the web app.
 */
/** Back up chats to the user's Google Drive (off by default). */
/** "How often?" when backup is turned on, or tapped to change (like WhatsApp). */
function FrequencyDialog({ current, onPick, onClose }) {
  const [choice, setChoice] = useState(current === 'off' ? 'daily' : current);
  return (
    <Modal
      title="Back up to Google Drive"
      onClose={onClose}
      className="backup-frequency"
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onPick(choice)}>
            {current === 'off' && choice !== 'off' ? 'Back up' : 'OK'}
          </button>
        </>
      }
    >
      <p className="hint">How often should ChatApp back up your chats to your Google account?</p>
      {FREQUENCIES.map((f) => (
        <label key={f.id} className="radio-row">
          <input type="radio" name="backup-frequency" checked={choice === f.id} onChange={() => setChoice(f.id)} /> {f.label}
        </label>
      ))}
    </Modal>
  );
}

function GoogleBackup({ user }) {
  const [state, setState] = useState(() => backupState(user.id));
  const [progress, setProgress] = useState(null); // 'Backing up 3 of 12…'
  const [asking, setAsking] = useState(false);
  const available = backupAvailable();
  const chats = () => Object.values(useChat.getState().conversations);
  const onProgress = (done, total) => setProgress(`Backing up ${Math.min(done + 1, total)} of ${total} chats…`);
  const label = FREQUENCIES.find((f) => f.id === state.frequency)?.label || 'Never';
  useEffect(prepareBackup, []);

  async function pick(frequency) {
    setAsking(false);
    const turningOn = !state.enabled && frequency !== 'off';
    if (turningOn) setProgress('Connecting to Google…');
    try {
      await setBackupFrequency({ frequency, chats: chats(), me: user.id, onProgress });
      if (turningOn) toast('Chats backed up to your Google Drive');
    } catch (e) {
      if (e.code !== 'CANCELLED' && e.message !== 'Cancelled') toast(e.message, 'error');
    } finally {
      setProgress(null);
      setState(backupState(user.id));
    }
  }

  async function now() {
    setProgress('Backing up…');
    try {
      await backUpNow({ chats: chats(), me: user.id, interactive: true, onProgress });
      toast('Backed up');
    } catch (e) {
      if (e.message !== 'Cancelled') toast(e.message, 'error');
    } finally {
      setProgress(null);
      setState(backupState(user.id));
    }
  }

  return (
    <div className="settings-group">
      <Toggle
        label="Back up chats to Google Drive"
        hint={
          available
            ? 'A copy of your chats (made on this device) is saved in your Google account’s Drive, in a private app folder. Photos and files aren’t included.'
            : 'Not available here yet.'
        }
        checked={state.enabled}
        disabled={!available || !!progress}
        onChange={(on) => (on ? setAsking(true) : pick('off'))}
      />
      {available && state.enabled && (
        <button className="settings-link" onClick={() => setAsking(true)} disabled={!!progress}>
          <span>
            Back up frequency
            <small>{label}</small>
          </span>
          <ChevronRight size={18} />
        </button>
      )}
      {asking && <FrequencyDialog current={state.frequency} onPick={pick} onClose={() => setAsking(false)} />}
      {progress && <p className="hint">{progress}</p>}
      {available && !progress && (
        <button
          className="btn btn-ghost"
          onClick={async () => {
            setProgress('Restoring from Google Drive…');
            await restoreChats(user.id);
            setProgress(null);
          }}
        >
          Restore chats from Google Drive
        </button>
      )}
      {state.enabled && !progress && (
        <div className="backup-status">
          <span className="hint">
            {state.lastAt ? `Last backup: ${new Date(state.lastAt).toLocaleString()}` : 'No backup yet'}
            {state.lastError ? ` · Last try failed: ${state.lastError}` : ''}
          </span>
          <button className="btn btn-ghost" onClick={now}>
            Back up now
          </button>
        </div>
      )}
      <button className="btn btn-ghost" onClick={pickAndImportChats} disabled={!!progress}>
        Import chats from an export file
      </button>
    </div>
  );
}

function MyChatLink({ user }) {
  const [text, setText] = useState('');
  const who = user.username || user.phone;
  if (!who) return null;
  const link = chatLink(who, text);
  const copy = () => navigator.clipboard?.writeText(link).then(() => toast('Link copied'), () => toast('Could not copy', 'error'));
  const share = () =>
    Capacitor.isNativePlatform()
      ? Share.share({ title: 'Chat with me on ChatApp', text: 'Chat with me on ChatApp', url: link }).catch(() => {})
      : navigator.share
        ? navigator.share({ title: 'Chat with me on ChatApp', url: link }).catch(() => {})
        : copy();
  return (
    <div className="settings-group chat-link">
      <span className="editable-label">My chat link</span>
      <code className="chat-link-url">{link}</code>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={300}
        placeholder="Message typed in for them (optional)"
        aria-label="Message for the link"
      />
      <div className="row-end">
        <button className="btn btn-ghost" onClick={copy}>
          <Copy size={16} /> Copy
        </button>
        <button className="btn btn-primary" onClick={share}>
          <Share2 size={16} /> Share
        </button>
      </div>
      <small className="hint">
        Anyone with it can open a chat with you{user.username ? ` (@${user.username})` : ' (it shows your number)'}. On a phone with ChatApp it opens the app.
      </small>
    </div>
  );
}

export default function SettingsPanel() {
  const user = useAuth((s) => s.user);
  const setUser = useAuth((s) => s.setUser);
  const { theme, wallpaper, enterToSend, sounds, autoDownloadRules, saveOffline, setPref } = useUI();

  async function update(body) {
    try {
      const { user: updated } = await api('/api/users/me', { method: 'PATCH', body });
      setUser(updated);
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  }

  const notifications = 'Notification' in window ? Notification.permission : 'unsupported';

  return (
    <SidePanel title="Settings">
      <div className="profile-card">
        <AvatarPicker url={user.avatarUrl} name={user.name} onChange={(avatarUrl) => update({ avatarUrl })} />
        {user.avatarUrl && (
          <button className="link-btn" onClick={() => update({ avatarUrl: null })}>
            Remove photo
          </button>
        )}
      </div>
      <div className="settings-group">
        <EditableField label="Your name (only you see it)" value={user.name} maxLength={60} onSave={(name) => update({ name })} />
        <UsernameField value={user.username} onSave={(username) => update({ username })} />
        <EditableField label="About" value={user.about || ''} maxLength={140} onSave={(about) => update({ about })} />
        <div className="editable">
          <span className="editable-label">Phone</span>
          <span className="editable-value">{user.phone}</span>
        </div>
        <div className="editable">
          <span className="editable-label">Email</span>
          <span className="editable-value">{user.email}</span>
        </div>
      </div>

      <h3 className="section-label">Privacy</h3>
      <div className="settings-group">
        <button className="settings-link" onClick={() => useUI.getState().openPanel('devices')}>
          <span>Linked devices</span>
          <ChevronRight size={18} />
        </button>
        <button className="settings-link" onClick={() => useUI.getState().openPanel('blocked')}>
          <span>Blocked contacts</span>
          <ChevronRight size={18} />
        </button>
        <Toggle
          label="Show my last seen"
          hint="When off, nobody sees when you were last online, and you can’t see anyone else’s last seen either"
          checked={user.settings?.showLastSeen !== false}
          onChange={(showLastSeen) => update({ settings: { showLastSeen } })}
        />
        <Toggle
          label="Show my phone number"
          hint={
            user.username
              ? 'When off, people who don’t have your number only see @' + user.username
              : 'Add a username to keep your number private. Without one, people see your number.'
          }
          checked={!user.username || !!user.settings?.showPhone}
          disabled={!user.username}
          onChange={(showPhone) => update({ settings: { showPhone } })}
        />
        <Toggle
          label="Share my email"
          hint="Let the people you chat with see your email address, and find you by it"
          checked={!!user.settings?.showEmail}
          onChange={(showEmail) => update({ settings: { showEmail } })}
        />
        <Toggle
          label="Share my activity in group insights"
          hint="Group admins see how many messages you sent and when you last posted. When off, you’re only part of the group’s totals."
          checked={user.settings?.shareGroupActivity !== false}
          onChange={(shareGroupActivity) => update({ settings: { shareGroupActivity } })}
        />
      </div>

      <h3 className="section-label">Appearance</h3>
      <div className="settings-group">
        <div className="segmented">
          {['system', 'light', 'dark'].map((t) => (
            <button key={t} className={theme === t ? 'active' : ''} onClick={() => setPref('theme', t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        <span className="editable-label">Chat wallpaper</span>
        <div className="wallpapers">
          {WALLPAPERS.map((w) => (
            <button
              key={w.id}
              className={`wallpaper-swatch wall-${w.id} ${wallpaper === w.id ? 'active' : ''}`}
              onClick={() => setPref('wallpaper', w.id)}
              aria-label={w.label}
              title={w.label}
            />
          ))}
        </div>
      </div>

      <h3 className="section-label">Chats & notifications</h3>
      <div className="settings-group">
        <Toggle label="Enter key sends message" hint="Shift+Enter adds a new line" checked={enterToSend} onChange={(v) => setPref('enterToSend', v)} />
        <Toggle label="Sounds" checked={sounds} onChange={(v) => setPref('sounds', v)} />
        <Toggle
          label="Keep chats offline"
          hint="Saves every chat’s messages on this device in the background, so chats you’ve read open without a connection"
          checked={saveOffline}
          onChange={(v) => {
            setPref('saveOffline', v);
            if (v) useChat.getState().backgroundSync();
          }}
        />
        {notifications === 'default' && (
          <button className="btn btn-ghost" onClick={requestNotificationPermission}>
            Enable desktop notifications
          </button>
        )}
        {notifications === 'denied' && <p className="hint">Notifications are blocked in your browser settings.</p>}
      </div>

      <h3 className="section-label">Media auto-download</h3>
      <div className="settings-group">
        <p className="hint">
          Downloaded media is saved on this device and opens offline. Anything not downloaded automatically is
          downloaded when you open it, or with “Save chat for offline” in a chat’s info.
        </p>
        <AutoDownloadSettings rules={autoDownloadRules} onChange={(rules) => setPref('autoDownloadRules', rules)} />
      </div>

      <h3 className="section-label">Storage</h3>
      <StorageRow />

      <h3 className="section-label">Chat backup</h3>
      <GoogleBackup user={user} />

      <h3 className="section-label">Chat link</h3>
      <MyChatLink user={user} />

      <h3 className="section-label">Help</h3>
      <div className="settings-group">
        <button className="settings-link" onClick={() => useUI.getState().openPanel('help')}>
          <span>Help and support</span>
          <ChevronRight size={18} />
        </button>
      </div>

      <button className="btn btn-danger-ghost btn-block logout" onClick={() => useUI.getState().setLogoutOpen(true)}>
        <LogOut size={18} /> Log out
      </button>
    </SidePanel>
  );
}
