import { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { CheckCircle2, Download, ExternalLink, Mail, MessageCircle, Share2, Users } from 'lucide-react';
import Modal from '../common/Modal.jsx';
import PinInput from './PinInput.jsx';
import { api, apiFile } from '../../lib/api.js';
import { openFile, saveToDevice, shareFile } from '../../lib/share.js';
import { toast, useUI } from '../../store/ui.js';
import { useAuth } from '../../store/auth.js';
import { useChat } from '../../store/chat.js';
import { useWallet } from '../../store/wallet.js';

// A transaction statement (PDF, made by the server from the ledger): the wallet's, or a group's
// (treasurer only). It goes to the person's own chat (message yourself), the group (treasurer:
// one shared copy for everyone, instead of each member asking the server), email (PIN needed:
// the statement leaves the app), and saved on the phone (Downloads/ChatApp) or computer.

const EMAIL_KEY = 'chatapp.statement.email';
const nairobiDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' }); // YYYY-MM-DD
const shift = (ymd, { months = 0, days = 0 }) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d + days));
  // (31 March − 1 month: the last day of February, not 3 March)
  if (months && t.getUTCDate() !== d && !days) t.setUTCDate(0);
  return t.toISOString().slice(0, 10);
};
const pretty = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export default function StatementDialog({ group, onClose }) {
  const wallet = useWallet((s) => s.wallet);
  const me = useAuth((s) => s.user?.id);
  useEffect(() => {
    if (!wallet) useWallet.getState().load().catch(() => {});
  }, [wallet]);
  const maxMonths = (group ? wallet?.limits?.groupStatementMonths : wallet?.limits?.statementMonths) || (group ? 3 : 6);

  const today = nairobiDay();
  const earliest = shift(today, { months: -maxMonths });
  const presets = useMemo(() => {
    const monthStart = `${today.slice(0, 8)}01`;
    const lastStart = shift(monthStart, { months: -1 });
    const list = [
      { id: 'this', label: 'This month', from: monthStart, to: today },
      { id: 'last', label: 'Last month', from: lastStart, to: shift(monthStart, { days: -1 }) },
      ...[1, 3, 6, 12].filter((n) => n <= maxMonths).map((n) => ({ id: `m${n}`, label: n === 1 ? 'Last 30 days' : `Last ${n} months`, from: n === 1 ? shift(today, { days: -30 }) : shift(today, { months: -n }), to: today })),
    ];
    return list.filter((p) => p.from >= earliest);
  }, [today, maxMonths, earliest]);

  const [preset, setPreset] = useState('m1');
  const [from, setFrom] = useState(shift(today, { days: -30 }));
  const [to, setTo] = useState(today);
  const [toChat, setToChat] = useState(true);
  const [toGroup, setToGroup] = useState(!!group);
  const [toEmail, setToEmail] = useState(false);
  const [download, setDownload] = useState(false);
  const [email, setEmail] = useState(() => localStorage.getItem(EMAIL_KEY) || '');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // [lines]
  const [saved, setSaved] = useState(null); // the PDF, to open or share after saving
  const onPhone = Capacitor.isNativePlatform();

  function choose(p) {
    setPreset(p.id);
    setFrom(p.from);
    setTo(p.to);
  }

  const emailOk = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email.trim());
  const rangeOk = from && to && from <= to && from >= earliest && to <= today;
  const anything = toChat || toGroup || toEmail || download;
  const query = `from=${from}&to=${to}`;
  const base = group ? `/api/group-finance/groups/${group.id}/statement` : '/api/wallet/statement';
  const caption = group ? `${group.name || 'Group'} statement, ${pretty(from)} to ${pretty(to)}` : `Wallet statement, ${pretty(from)} to ${pretty(to)}`;

  async function selfChatId() {
    const { conversation } = await api('/api/conversations/direct', { method: 'POST', body: { userId: me } });
    useChat.getState().upsertConversation(conversation);
    return conversation.id;
  }

  async function make(proof) {
    setError('');
    setBusy(true);
    const lines = [];
    try {
      if (toEmail) {
        const r = await api(`${base}/email`, { method: 'POST', body: { from, to, email: email.trim(), pin: proof || pin } });
        localStorage.setItem(EMAIL_KEY, email.trim());
        lines.push(`Emailed to ${r.sentTo}`);
      }
      if (toChat || toGroup || download) {
        const file = await apiFile(`${base}?${query}`, 'statement.pdf');
        const chat = useChat.getState();
        if (toGroup && group) {
          chat.sendMedia(group.id, file, { type: 'file', text: `${caption}. Shared by the treasurer.` });
          lines.push('Shared in the group');
        }
        if (toChat) {
          chat.sendMedia(await selfChatId(), file, { type: 'file', text: caption });
          lines.push('Sent to your chat (message yourself)');
        }
        if (download) {
          const where = await saveToDevice(file, file.name);
          setSaved(file);
          lines.push(where ? `Saved to ${where}` : 'Saved');
        }
      }
      setDone(lines);
    } catch (e) {
      setError(e.message);
      setPin('');
      if (lines.length) setDone(lines); // (the email went; the rest didn't)
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Modal title="Statement" onClose={onClose}>
        <div className="money-result">
          <CheckCircle2 size={44} className="ok" />
          {done.map((l) => (
            <p key={l}>{l}</p>
          ))}
          {error && <p className="form-error">{error}</p>}
          {saved && (
            <div className="statement-file-actions">
              <button className="btn btn-ghost" onClick={() => openFile(saved, saved.name).catch((e) => toast(e.message, 'error'))}>
                <ExternalLink size={16} /> Open
              </button>
              <button className="btn btn-ghost" onClick={() => shareFile(saved, saved.name, { title: 'Share statement' }).catch((e) => toast(e.message, 'error'))}>
                <Share2 size={16} /> Share
              </button>
              <button className="btn btn-ghost" onClick={() => (onClose(), useUI.getState().setIncomingShare({ files: [saved], text: '' }))}>
                <MessageCircle size={16} /> Send in ChatApp
              </button>
            </div>
          )}
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={group ? 'Group statement' : 'Statement'} onClose={onClose}>
      <div className="money-form statement-form">
        <p className="hint">
          {group
            ? `A PDF of ${group.name || 'the group'}’s money: every contribution, payment and refund, with balances. Share it in the group so members can see it. Up to ${maxMonths} month${maxMonths === 1 ? '' : 's'} back.`
            : `A PDF of your wallet: every top-up, send, withdrawal and fee, with your balance after each. Up to ${maxMonths} months back.`}
        </p>

        <span className="field-label">Period</span>
        <div className="chip-row">
          {presets.map((p) => (
            <button key={p.id} type="button" className={`chip ${preset === p.id ? 'active' : ''}`} onClick={() => choose(p)}>
              {p.label}
            </button>
          ))}
          <button type="button" className={`chip ${preset === 'custom' ? 'active' : ''}`} onClick={() => setPreset('custom')}>
            Choose dates
          </button>
        </div>
        {preset === 'custom' ? (
          <div className="statement-dates">
            <label className="admin-field">
              <span>From</span>
              <input type="date" value={from} min={earliest} max={to || today} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="admin-field">
              <span>To</span>
              <input type="date" value={to} min={from || earliest} max={today} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        ) : (
          <p className="hint">
            {pretty(from)} to {pretty(to)}
          </p>
        )}
        {!rangeOk && <p className="form-error">Choose dates from {pretty(earliest)} to today, the start before the end.</p>}

        <span className="field-label">Send it to</span>
        <div className="statement-targets">
          {group && (
            <label className="check-row">
              <input type="checkbox" checked={toGroup} onChange={(e) => setToGroup(e.target.checked)} />
              <Users size={18} />
              <span>
                This group
                <small>One copy for every member, end-to-end encrypted</small>
              </span>
            </label>
          )}
          <label className="check-row">
            <input type="checkbox" checked={toChat} onChange={(e) => setToChat(e.target.checked)} />
            <MessageCircle size={18} />
            <span>
              My chat
              <small>Message yourself: kept in your own chat</small>
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={toEmail} onChange={(e) => setToEmail(e.target.checked)} />
            <Mail size={18} />
            <span>
              Email
              <small>Needs your PIN</small>
            </span>
          </label>
          {toEmail && (
            <label className="admin-field">
              <span>Email address</span>
              <input type="email" inputMode="email" autoComplete="email" value={email} placeholder="you@example.com" onChange={(e) => setEmail(e.target.value)} />
            </label>
          )}
          <label className="check-row">
            <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
            <Download size={18} />
            <span>
              {onPhone ? 'Save to this phone' : 'Save to this computer'}
              <small>{onPhone ? 'In Downloads/ChatApp, where your Files app finds it' : 'Download the PDF'}</small>
            </span>
          </label>
        </div>
        {toEmail && <PinInput value={pin} onChange={setPin} onEnter={() => make()} onFingerprint={emailOk && rangeOk ? make : undefined} fingerprintTitle="Email the statement" />}
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !rangeOk || !anything || (toEmail && (!emailOk || pin.length !== 6))} onClick={() => make()}>
          {busy ? 'Making the statement…' : 'Make statement'}
        </button>
      </div>
    </Modal>
  );
}
