import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, FileSearch, MessageCircle, Share2, FileSpreadsheet, RefreshCw, Search, ShieldCheck, Wallet } from 'lucide-react';
import { api, apiFile } from '../../lib/api.js';
import { openFile, saveToDevice, shareFile } from '../../lib/share.js';
import { formatListTime } from '../../lib/format.js';
import { toast, useUI } from '../../store/ui.js';
import Modal from '../common/Modal.jsx';

const kes = (n) => `KES ${Number(n || 0).toLocaleString('en-KE')}`;
const KIND = { topup: 'Top-up', send: 'Send', withdrawal: 'Withdrawal', commission_withdrawal: 'Commission withdrawal', contribution: 'Group contribution', group_withdrawal: 'Group payout (M-Pesa)', group_send: 'Group payout (wallet)', group_refund: 'Group refund' };
const PERIODS = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, 'Year'],
  [0, 'All time'],
];
const STATUS_TONE = { completed: '', failed: 'danger', review: 'alert', processing: 'alert', pending: '' };

function Tile({ label, value, sub, tone }) {
  return (
    <div className={`admin-stat ${tone || ''}`}>
      <span className="admin-stat-label">{label}</span>
      <strong className="admin-stat-value">{value}</strong>
      {sub && <span className="admin-stat-sub">{sub}</span>}
    </div>
  );
}

/** Commission → M-Pesa, confirmed with the admin's password. */
function CommissionDialog({ available, onClose }) {
  const [amount, setAmount] = useState(String(available || ''));
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  const amt = Math.floor(Number(amount) || 0);
  async function submit() {
    setBusy(true);
    try {
      const { transaction } = await api('/api/admin/money/commission/withdraw', { method: 'POST', body: { amount: amt, phone, password }, headers: { 'Idempotency-Key': key.current } });
      toast(transaction.status === 'failed' ? `Not paid: ${transaction.resultDesc}` : `${kes(amt)} on its way to ${transaction.phone}`, transaction.status === 'failed' ? 'error' : undefined);
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Withdraw commission"
      onClose={() => onClose(false)}
      footer={
        <button className="btn btn-primary" onClick={submit} disabled={busy || amt < 10 || amt > available || phone.length < 9 || !password}>
          {busy ? 'Sending…' : `Send ${kes(amt)} to M-Pesa`}
        </button>
      }
    >
      <p className="hint">ChatApp’s commission available: {kes(available)}. It’s paid by M-Pesa B2C from the paybill.</p>
      <label className="admin-field">
        <span>Amount (KES)</span>
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
      </label>
      <label className="admin-field">
        <span>M-Pesa number</span>
        <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="07…" />
      </label>
      <label className="admin-field">
        <span>Your password (to confirm)</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      </label>
    </Modal>
  );
}

/** "1500: 5" per line → [{ upTo: 1500, fee: 5 }] */
const parseBands = (text) =>
  String(text || '')
    .split(/\n+/)
    .map((l) => l.replace(/[, ]/g, '').split(':'))
    .filter((x) => x[0])
    .map(([upTo, fee]) => ({ upTo: Number(upTo), fee: Number(fee) }))
    .sort((a, b) => a.upTo - b.upTo);
const bandFor = (amount, bands) => (bands.length ? (bands.find((b) => amount <= b.upTo) || bands[bands.length - 1]).fee : 0);

/** The 'cover' rule as users see it (the same sum the server makes): per range, M-Pesa's charge + commission. */
function coverRows(costs, commissions, freeBelow) {
  const edges = [...new Set([...costs.map((b) => b.upTo), ...commissions.map((b) => b.upTo), ...(freeBelow > 1 ? [freeBelow - 1] : [])])].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  return edges.map((upTo, i) => {
    const from = i ? edges[i - 1] + 1 : 1;
    if (upTo < freeBelow) return { from, upTo, mpesa: 0, commission: 0, fee: 0 };
    const mpesa = bandFor(upTo, costs);
    const commission = bandFor(upTo, commissions);
    return { from, upTo, mpesa, commission, fee: mpesa + commission };
  });
}

/** Fees, limits, M-Pesa's charges and statements (password to save). */
function SettingsDialog({ current, onClose }) {
  const toText = (bands) => (bands || []).map((x) => `${x.upTo}: ${x.fee}`).join('\n');
  const [s, setS] = useState({
    ...current,
    feeMode: current.feeMode || 'cover',
    feeRatePct: String(+((current.feeRate ?? 0.015) * 100).toFixed(3)),
    feeText: toText(current.withdrawFees),
    commissionText: toText(current.commissionFees),
    payoutText: toText(current.payoutCosts),
    topupText: toText(current.topupCosts),
    statementMonths: current.statementMonths ?? 6,
    groupStatementMonths: current.groupStatementMonths ?? 3,
    groupUnverifiedCap: current.groupUnverifiedCap ?? 10000,
  });
  const [password, setPassword] = useState('');
  const set = (k) => (e) => setS((x) => ({ ...x, [k]: e.target.value }));
  const field = (k, label, hint) => (
    <label className="admin-field">
      <span>
        {label}
        {hint && <small className="admin-muted"> · {hint}</small>}
      </span>
      <input inputMode="decimal" value={s[k]} onChange={set(k)} />
    </label>
  );
  const preview = s.feeMode === 'cover' ? coverRows(parseBands(s.payoutText), parseBands(s.commissionText), Number(s.feeFreeBelow) || 0) : [];
  async function save() {
    try {
      const n = (k) => Number(s[k]);
      await api('/api/admin/money/settings', {
        method: 'PUT',
        body: {
          feeMode: s.feeMode,
          feeRate: Number(s.feeRatePct) / 100,
          feeMin: n('feeMin'),
          feeFreeBelow: n('feeFreeBelow'),
          withdrawFees: parseBands(s.feeText),
          commissionFees: parseBands(s.commissionText),
          statementMonths: n('statementMonths'),
          groupUnverifiedCap: n('groupUnverifiedCap'),
          groupStatementMonths: n('groupStatementMonths'),
          topupMax: n('topupMax'),
          sendMax: n('sendMax'),
          sendDailyMax: n('sendDailyMax'),
          withdrawMax: n('withdrawMax'),
          withdrawDailyMax: n('withdrawDailyMax'),
          payoutCosts: parseBands(s.payoutText),
          topupCosts: parseBands(s.topupText),
          password,
        },
      });
      toast('Settings saved');
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  return (
    <Modal
      title="Fees, limits and M-Pesa charges"
      className="ag-wide"
      onClose={() => onClose(false)}
      footer={
        <button className="btn btn-primary" onClick={save} disabled={!password}>
          Save
        </button>
      }
    >
      <p className="hint">Sending to another ChatApp user is always free. The fee applies to withdrawals (money leaving ChatApp). Tables: one range per line, <code>up to: amount</code>, e.g. <code>1500: 5</code>.</p>

      <h4>What M-Pesa charges ChatApp</h4>
      <p className="hint">From your paybill’s Safaricom tariff. Daraja B2C (bulk payment): free up to KES 100, then 5 up to 1,500, 9 up to 5,000, 11 up to 20,000 and 13 up to 250,000.</p>
      <div className="admin-two">
        <label className="admin-field">
          <span>Payouts (B2C: withdrawals)</span>
          <textarea rows={5} value={s.payoutText} onChange={set('payoutText')} />
        </label>
        <label className="admin-field">
          <span>Top-ups (empty if customers pay)</span>
          <textarea rows={5} value={s.topupText} onChange={set('topupText')} />
        </label>
      </div>

      <div className="admin-field">
        <span>Withdrawal fee rule (what users pay)</span>
        <div className="segmented">
          {[
            ['cover', 'M-Pesa charge + commission'],
            ['table', 'Fixed table'],
            ['percent', 'Percentage'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={s.feeMode === k ? 'active' : ''} onClick={() => setS((x) => ({ ...x, feeMode: k }))}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {s.feeMode === 'cover' && (
        <>
          <p className="hint">Users pay M-Pesa’s charge for their withdrawal plus ChatApp’s commission for that range, so every withdrawal pays for itself. If Safaricom changes its charges, update the payouts table above and the fees follow.</p>
          <label className="admin-field">
            <span>ChatApp commission</span>
            <textarea rows={8} value={s.commissionText} onChange={set('commissionText')} />
          </label>
          {field('feeFreeBelow', 'Free below (KES)', '101 = free up to 100')}
          <div className="admin-table-wrap">
            <table className="admin-table fee-preview">
              <thead>
                <tr>
                  <th>Withdrawal (KES)</th>
                  <th>M-Pesa</th>
                  <th>Commission</th>
                  <th>User pays</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((r) => (
                  <tr key={r.upTo}>
                    <td>
                      {r.from.toLocaleString()} – {r.upTo.toLocaleString()}
                    </td>
                    <td>{r.mpesa}</td>
                    <td>{r.commission}</td>
                    <td>
                      <strong>{r.fee ? r.fee : 'Free'}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {s.feeMode === 'table' && (
        <label className="admin-field">
          <span>
            Withdrawal fees
            <small className="admin-muted"> · e.g. <code>99: 0</code> then <code>500: 7</code>. Check each is above M-Pesa’s charge.</small>
          </span>
          <textarea rows={11} value={s.feeText} onChange={set('feeText')} />
        </label>
      )}
      {s.feeMode === 'percent' && (
        <>
          {field('feeRatePct', 'Withdrawal fee (%)', 'e.g. 1.5')}
          {field('feeMin', 'Minimum fee (KES)')}
          {field('feeFreeBelow', 'Free below (KES)', 'withdrawals under this pay no fee')}
        </>
      )}

      <h4>Limits</h4>
      <div className="admin-two">
        {field('topupMax', 'Largest top-up (KES)')}
        {field('sendMax', 'Largest send (KES)')}
        {field('sendDailyMax', 'Sends per day (KES)')}
        {field('withdrawMax', 'Largest withdrawal (KES)')}
        {field('withdrawDailyMax', 'Withdrawals per day (KES)')}
      </div>

      <h4>Groups not yet verified</h4>
      <p className="hint">A group can turn payments on before its officiating admin verifies their ID. Until the officiating admin, treasurer and every signatory are chosen and ID-verified, its pot (all its harambees, chamas and bills together) can hold at most this much, and approvers who aren’t verified yet can approve payouts up to this much. The treasurer always needs a verified ID.</p>
      {field('groupUnverifiedCap', 'Most an unverified group can hold (KES)')}

      <h4>Statements</h4>
      <p className="hint">How far back people can ask for a transaction statement (1 to 24 months). Only a group’s treasurer can make the group’s statement, and shares it in the group.</p>
      <div className="admin-two">
        {field('statementMonths', 'Personal statements (months)')}
        {field('groupStatementMonths', 'Group statements (months)')}
      </div>

      <label className="admin-field">
        <span>Your password (to confirm)</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      </label>
    </Modal>
  );
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

const GROUP_FILTERS = [
  ['all', 'All groups'],
  ['on', 'Payments on'],
  ['pending', 'In progress'],
  ['off', 'Payments off'],
  ['money', 'Holding money'],
];

/** Reports for any period, as PDF or CSV (spreadsheets). */
function ReportDialog({ onClose }) {
  const [type, setType] = useState('summary');
  const [format, setFormat] = useState('pdf');
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null); // { file, where }: the last report, to open or share
  const [groupFilter, setGroupFilter] = useState('all');
  const [groupName, setGroupName] = useState('');
  const [withTxns, setWithTxns] = useState(false);
  const quick = [
    ['Last 7 days', 7],
    ['Last 30 days', 30],
    ['Last 90 days', 90],
    ['Last year', 365],
  ];
  const monthStart = `${today().slice(0, 8)}01`;
  async function make() {
    setBusy(true);
    try {
      const extra = type === 'groups' ? `&groups=${groupFilter}${withTxns ? '&withTxns=1' : ''}${groupName.trim() ? `&q=${encodeURIComponent(groupName.trim())}` : ''}` : '';
      const file = await apiFile(`/api/admin/money/report?type=${type}&format=${format}&from=${from}&to=${to}${extra}`, `report.${format}`);
      setMade({ file, where: await saveToDevice(file, file.name) });
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Reports"
      onClose={onClose}
      footer={
        <button className="btn btn-primary" onClick={make} disabled={busy || !from || !to || from > to}>
          <Download size={16} /> {busy ? 'Making the report…' : 'Download'}
        </button>
      }
    >
      {made && (
        <div className="report-made">
          <CheckCircle2 size={20} className="ok" />
          <span>
            <strong>{made.file.name}</strong>
            <small>{made.where ? `Saved to ${made.where}` : 'Saved'}</small>
          </span>
          <button className="btn btn-ghost" onClick={() => openFile(made.file, made.file.name).catch((e) => toast(e.message, 'error'))}>
            <ExternalLink size={16} /> Open
          </button>
          <button className="btn btn-ghost" onClick={() => shareFile(made.file, made.file.name, { title: 'Share report' }).catch((e) => toast(e.message, 'error'))}>
            <Share2 size={16} /> Share
          </button>
          <button className="btn btn-ghost" onClick={() => useUI.getState().setIncomingShare({ files: [made.file], text: '' })}>
            <MessageCircle size={16} /> Send in ChatApp
          </button>
        </div>
      )}
      <div className="admin-field">
        <span>Report</span>
        <div className="segmented">
          {[
            ['summary', 'Money summary'],
            ['transactions', 'All transactions'],
            ['groups', 'Groups'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={type === k ? 'active' : ''} onClick={() => setType(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        {
          {
            summary: 'Totals by kind, commission against M-Pesa’s charges, by withdrawal size and by day, and the money held now.',
            transactions: 'Every top-up, send, withdrawal and group payment started in the period, with its status, fee, M-Pesa charge, ChatApp reference and M-Pesa receipt (when there is one).',
            groups: 'Groups with their payments state, officiating admin and treasurer, pot today and the money in and out in the period.',
          }[type]
        }
      </p>
      {type === 'groups' && (
        <>
          <div className="admin-field">
            <span>Which groups</span>
            <div className="chip-row admin-periods">
              {GROUP_FILTERS.map(([k, l]) => (
                <button key={k} type="button" className={`chip ${groupFilter === k ? 'active' : ''}`} onClick={() => setGroupFilter(k)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <label className="admin-field">
            <span>Name contains (optional)</span>
            <input value={groupName} maxLength={60} onChange={(e) => setGroupName(e.target.value)} placeholder="e.g. welfare" />
          </label>
          <label className="check-row">
            <input type="checkbox" checked={withTxns} onChange={(e) => setWithTxns(e.target.checked)} />
            <span>
              Include each group’s transactions
              <small>Every contribution, payout, send and refund in the period, group by group, with references</small>
            </span>
          </label>
        </>
      )}
      <div className="chip-row admin-periods">
        {quick.map(([l, n]) => (
          <button key={n} type="button" className={`chip ${from === daysAgo(n) && to === today() ? 'active' : ''}`} onClick={() => (setFrom(daysAgo(n)), setTo(today()))}>
            {l}
          </button>
        ))}
        <button type="button" className={`chip ${from === monthStart && to === today() ? 'active' : ''}`} onClick={() => (setFrom(monthStart), setTo(today()))}>
          This month
        </button>
      </div>
      <div className="admin-two">
        <label className="admin-field">
          <span>From</span>
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="admin-field">
          <span>To</span>
          <input type="date" value={to} min={from} max={today()} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <div className="admin-field">
        <span>Format</span>
        <div className="segmented">
          {[
            ['pdf', 'PDF (to read or print)'],
            ['csv', 'CSV (Excel, Sheets)'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={format === k ? 'active' : ''} onClick={() => setFormat(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** Is a statement someone shows us genuine? Look up the reference printed on it. */
function StatementCheckDialog({ onClose }) {
  const [ref, setRef] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  async function check() {
    setError('');
    setResult(null);
    try {
      setResult((await api(`/api/admin/money/statements/${encodeURIComponent(ref.trim())}`)).statement);
    } catch (e) {
      setError(e.message);
    }
  }
  const day = (d) => new Date(d).toLocaleDateString('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Modal title="Check a statement" onClose={onClose}>
      <p className="hint">Every statement has a reference like ST-1A2B3C4D5E on each page. Enter it to see what ChatApp actually issued, then compare with the copy you were shown.</p>
      <label className="admin-field">
        <span>Statement reference</span>
        <input value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && check()} placeholder="ST-…" />
      </label>
      <button className="btn btn-primary" onClick={check} disabled={ref.trim().length < 6}>
        Check
      </button>
      {error && <p className="form-error">{error}</p>}
      {result && (
        <div className="money-breakdown">
          <span>Issued</span>
          <strong>{formatListTime(result.at)}</strong>
          <span>{result.kind === 'group' ? 'Group' : 'Wallet of'}</span>
          <strong>{result.kind === 'group' ? `${result.group} (by ${result.by}, treasurer)` : result.by}</strong>
          <span>Period</span>
          <strong>
            {day(result.from)} to {day(new Date(new Date(result.to) - 1))}
          </strong>
          <span>Opening balance</span>
          <strong>{kes(result.opening)}</strong>
          <span>Closing balance</span>
          <strong>{kes(result.closing)}</strong>
          <span>Transactions</span>
          <strong>{result.rows}</strong>
          {result.emailedTo && (
            <>
              <span>Emailed to</span>
              <strong>{result.emailedTo}</strong>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** A payout M-Pesa didn't answer clearly: check with M-Pesa, then settle or refund. */
function ResolveDialog({ txn, onClose }) {
  const [note, setNote] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  async function act(outcome) {
    if (outcome === 'refund' && !window.confirm('Refund only if you are sure M-Pesa did NOT pay it. Refund now?')) return;
    setBusy(true);
    try {
      await api(`/api/admin/money/transactions/${txn.id}/resolve`, { method: 'POST', body: { outcome, note, password } });
      toast(outcome === 'paid' ? 'Marked as paid' : 'Refunded');
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    try {
      await api(`/api/admin/money/transactions/${txn.id}/check`, { method: 'POST' });
      toast('Asked M-Pesa. The answer appears on the payout in a few seconds (reload).');
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  return (
    <Modal title="Payout under review" onClose={() => onClose(false)}>
      <p>
        {kes(txn.amount)} to {txn.phone} · {txn.user?.name}
      </p>
      <p className="hint">{txn.reviewReason}</p>
      {txn.statusCheck && (
        <p className="admin-warn">
          M-Pesa says: {txn.statusCheck.status} · {txn.statusCheck.desc} ({formatListTime(txn.statusCheck.at)})
        </p>
      )}
      <button className="btn btn-ghost" onClick={check}>
        <RefreshCw size={16} /> Ask M-Pesa what happened
      </button>
      <label className="admin-field">
        <span>How you know (kept in the record)</span>
        <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. M-Pesa statement shows receipt SKD…" />
      </label>
      <label className="admin-field">
        <span>Your password</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <div className="admin-actions">
        <button className="btn btn-danger" disabled={busy || note.trim().length < 5 || !password} onClick={() => act('refund')}>
          Not paid: refund
        </button>
        <button className="btn btn-primary" disabled={busy || note.trim().length < 5 || !password} onClick={() => act('paid')}>
          It was paid
        </button>
      </div>
    </Modal>
  );
}

export default function AdminMoney({ openUser }) {
  const [s, setS] = useState(null);
  const [days, setDays] = useState(30);
  const [list, setList] = useState(null);
  const [filter, setFilter] = useState({ kind: '', status: '', q: '' });
  const [dialog, setDialog] = useState(null); // commission | settings | {resolve: txn}
  const [ledger, setLedger] = useState(null);
  const [balance, setBalance] = useState(null);
  const seq = useRef(0);

  const loadSummary = useCallback(() => api(`/api/admin/money/summary?days=${days}`).then(setS, (e) => toast(e.message, 'error')), [days]);
  const loadList = useCallback(async () => {
    const n = ++seq.current;
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    try {
      const d = await api(`/api/admin/money/transactions?${q}`);
      if (n === seq.current) setList(d.transactions);
    } catch (e) {
      toast(e.message, 'error');
    }
  }, [filter]);
  useEffect(() => {
    loadSummary();
  }, [loadSummary]);
  useEffect(() => {
    const t = setTimeout(loadList, 250);
    return () => clearTimeout(t);
  }, [loadList]);

  async function verify() {
    setLedger({ checking: true });
    try {
      setLedger(await api('/api/admin/money/verify', { method: 'POST' }));
    } catch (e) {
      setLedger(null);
      toast(e.message, 'error');
    }
  }

  async function checkBalance() {
    setBalance({ status: 'pending' });
    try {
      const { ref } = await api('/api/admin/money/mpesa-balance', { method: 'POST' });
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const b = await api(`/api/admin/money/mpesa-balance/${ref}`);
        if (b.status !== 'pending') {
          setBalance(b);
          loadSummary();
          return;
        }
      }
      setBalance({ status: 'timeout', desc: 'No answer yet from M-Pesa. Try again later.' });
    } catch (e) {
      setBalance({ status: 'failed', desc: e.message });
    }
  }

  if (!s) return <p className="panel-empty">Loading…</p>;
  const b = s.balances;
  const p = s.period;
  const pf = s.profit;
  const mpesaTotal = s.mpesaBalance?.balances ? Object.values(s.mpesaBalance.balances).reduce((n, v) => n + (Number(v) || 0), 0) : null;
  const svc = s.service || {};
  const periodName = PERIODS.find(([d]) => d === s.days)?.[1] || '';
  const bandName = (x) => (x.to == null ? `${kes(x.from)} and up` : `${kes(x.from)} – ${kes(x.to - 1)}`);
  return (
    <div className="admin-money">
      {svc.error ? (
        <div className="admin-todo">
          <strong>
            <AlertTriangle size={16} /> The M-Pesa server can’t be reached
          </strong>
          <span className="admin-muted">{svc.error}. Top-ups and withdrawals wait until it’s back.</span>
        </div>
      ) : (
        <p className="hint">
          <ShieldCheck size={14} /> M-Pesa server: {svc.mock ? 'TEST MODE (no real money)' : svc.live ? 'live' : 'sandbox'}
          {svc.callbacks === false && !svc.mock && ' · callback URL not set (MPESA_PUBLIC_URL): top-ups and payouts are refused'}
        </p>
      )}
      {s.needsReview > 0 && (
        <div className="admin-todo">
          <strong>{s.needsReview === 1 ? '1 payout needs checking' : `${s.needsReview} payouts need checking`}</strong>
          <button className="admin-todo-item" onClick={() => setFilter({ kind: '', status: 'review', q: '' })}>
            Show them
          </button>
        </div>
      )}

      <h3 className="section-label">Money held now</h3>
      <div className="admin-stats">
        <Tile label="In people’s wallets" value={kes(b.inWallets)} sub={`${s.wallets} wallets · ${s.fundedWallets} with money`} />
        <Tile label="In group pots" value={kes(b.inGroupPots)} sub="harambees, chamas, bills" />
        <Tile label="ChatApp commission" value={kes(b.commission)} sub="yours to withdraw" />
        <Tile label="Payouts on their way" value={kes(b.onTheWay)} sub={`${s.processing} processing`} tone={s.needsReview ? 'alert' : ''} />
        <Tile
          label="M-Pesa should hold"
          value={kes(b.expectedAtMpesa)}
          sub={mpesaTotal != null ? `M-Pesa reported ${kes(mpesaTotal)} (${formatListTime(s.mpesaBalance.at)})` : 'all of the above'}
          tone={mpesaTotal != null && mpesaTotal < b.expectedAtMpesa ? 'alert' : ''}
        />
        {s.chargesAccount && <Tile label="M-Pesa charges account" value={kes(s.chargesAccount.balance)} sub={`after the last payout · ${formatListTime(s.chargesAccount.at)}`} tone={s.chargesAccount.balance < 500 ? 'alert' : ''} />}
      </div>

      <div className="admin-periods" role="tablist" aria-label="Period">
        {PERIODS.map(([d, l]) => (
          <button key={d} className={`chip ${s.days === d ? 'active' : ''}`} onClick={() => setDays(d)}>
            {l}
          </button>
        ))}
      </div>

      <h3 className="section-label">Income and M-Pesa charges · {periodName}</h3>
      <div className="admin-stats">
        <Tile label="Commission earned" value={kes(pf.earned)} sub={`from ${p.withdrawals.count + p.groupWithdrawals.count} withdrawals`} />
        <Tile label="M-Pesa payout charges" value={kes(pf.payoutCost)} sub="estimate, from your charges table" />
        <Tile label="M-Pesa top-up charges" value={kes(pf.topupCost)} sub={pf.topupCost ? 'paid by ChatApp' : 'none: customers pay (Business Bouquet)'} />
        <Tile label="Net" value={kes(pf.net)} sub={pf.net < 0 ? 'losing money' : 'after M-Pesa charges'} tone={pf.net < 0 ? 'alert' : ''} />
      </div>
      {pf.losingPayouts > 0 && (
        <p className="admin-warn">
          <AlertTriangle size={14} /> {pf.losingPayouts} payout{pf.losingPayouts === 1 ? '' : 's'} cost more in M-Pesa charges than the fee collected (see “By withdrawal size”). Free withdrawals always cost ChatApp the M-Pesa charge.
        </p>
      )}

      <h3 className="section-label">Activity · {periodName}</h3>
      <div className="admin-stats">
        <Tile label="Top-ups" value={kes(p.topups.amount)} sub={`${p.topups.count} by ${p.topups.people} people`} />
        <Tile label="Sends (free)" value={kes(p.sends.amount)} sub={`${p.sends.count} by ${p.sends.people} people`} />
        <Tile label="Withdrawals" value={kes(p.withdrawals.amount)} sub={`${p.withdrawals.count} · fees ${kes(p.withdrawals.fees)}`} />
        <Tile label="Group contributions" value={kes(p.contributions.amount)} sub={`${p.contributions.count} by ${p.contributions.people} people`} />
        <Tile label="Group payouts" value={kes(p.groupWithdrawals.amount + p.groupSends.amount)} sub={`${p.groupWithdrawals.count} to M-Pesa · ${p.groupSends.count} to wallets`} />
        <Tile label="Group refunds" value={kes(p.groupRefunds.amount)} sub={`${p.groupRefunds.count} refunds`} />
        <Tile label="New wallets" value={String(s.newWallets)} sub={`${s.failed} failed transactions`} tone={s.failed ? 'alert' : ''} />
      </div>

      <div className="admin-user-actions">
        <button className="btn btn-primary" onClick={() => setDialog('commission')} disabled={b.commission < 10}>
          <Wallet size={16} /> Withdraw commission
        </button>
        <button className="btn btn-ghost" onClick={() => setDialog('settings')}>
          Fees, limits and M-Pesa charges
        </button>
        <button className="btn btn-ghost" onClick={checkBalance} disabled={balance?.status === 'pending'}>
          <RefreshCw size={16} /> {balance?.status === 'pending' ? 'Asking M-Pesa…' : 'Check M-Pesa balance'}
        </button>
        <button className="btn btn-ghost" onClick={() => setDialog('reports')}>
          <FileSpreadsheet size={16} /> Reports
        </button>
        <button className="btn btn-ghost" onClick={() => setDialog('statement')}>
          <FileSearch size={16} /> Check a statement
        </button>
        <button className="btn btn-ghost" onClick={verify} disabled={ledger?.checking}>
          <ShieldCheck size={16} /> {ledger?.checking ? 'Checking…' : 'Check the ledger'}
        </button>
      </div>
      <p className="hint">
        Withdrawal fees{s.settings.feeMode === 'cover' ? ' (M-Pesa charge + commission)' : ''}: {s.settings.feeMode === 'percent' ? `free below ${kes(s.settings.feeFreeBelow)}, then ${+(s.settings.feeRate * 100).toFixed(3)}% (at least ${kes(s.settings.feeMin)})` : (s.settings.feeMode === 'cover' ? coverRows(s.settings.payoutCosts, s.settings.commissionFees, s.settings.feeFreeBelow) : s.settings.withdrawFees.map((x, i) => ({ ...x, from: i ? s.settings.withdrawFees[i - 1].upTo + 1 : 1 }))).map((x) => `${x.from.toLocaleString()}–${x.upTo.toLocaleString()}: ${x.fee ? kes(x.fee) : 'free'}`).join(' · ')}. Sends between ChatApp users are free. Statements: {s.settings.statementMonths} months back (groups {s.settings.groupStatementMonths}).
      </p>

      {s.bands.length > 0 && (
        <>
          <h3 className="section-label">By withdrawal size · {periodName}</h3>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Amount</th>
                  <th>Payouts</th>
                  <th>Total paid</th>
                  <th>Fees</th>
                  <th>M-Pesa charges</th>
                  <th>Net</th>
                  <th>Losing</th>
                </tr>
              </thead>
              <tbody>
                {s.bands.map((x) => (
                  <tr key={x.from}>
                    <td>{bandName(x)}</td>
                    <td>{x.count}</td>
                    <td>{kes(x.amount)}</td>
                    <td>{kes(x.fees)}</td>
                    <td>{kes(x.cost)}</td>
                    <td className={x.fees - x.cost < 0 ? 'admin-neg' : ''}>{kes(x.fees - x.cost)}</td>
                    <td>{x.losing || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {s.daily.length > 0 && (
        <>
          <h3 className="section-label">By day</h3>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Top-ups</th>
                  <th>Sends</th>
                  <th>Withdrawals</th>
                  <th>Contributions</th>
                  <th>Group payouts</th>
                  <th>Fees</th>
                  <th>M-Pesa charges</th>
                </tr>
              </thead>
              <tbody>
                {s.daily.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td>{kes(d.topups)}</td>
                    <td>{kes(d.sends)}</td>
                    <td>{kes(d.withdrawals)}</td>
                    <td>{kes(d.contributions)}</td>
                    <td>{kes(d.groupPayouts)}</td>
                    <td>{kes(d.fees)}</td>
                    <td>{kes(d.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="admin-two">
        <div>
          <h3 className="section-label">Biggest wallets</h3>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <tbody>
                {s.topWallets.map((w) => (
                  <tr key={w.user} className="clickable" onClick={() => openUser(w.user)}>
                    <td>{w.name}</td>
                    <td className="admin-muted">{w.phone}</td>
                    <td>{kes(w.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!s.topWallets.length && <p className="panel-empty">No money in wallets.</p>}
          </div>
        </div>
        <div>
          <h3 className="section-label">Biggest group pots</h3>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <tbody>
                {s.topPots.map((x) => (
                  <tr key={x.item}>
                    <td>{x.title}</td>
                    <td className="admin-muted">
                      {x.type} · {x.group?.name || '?'}
                    </td>
                    <td>{kes(x.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!s.topPots.length && <p className="panel-empty">No money in group pots.</p>}
          </div>
        </div>
      </div>
      {balance && balance.status !== 'pending' && (
        <p className={balance.status === 'success' ? 'hint' : 'form-error'}>
          M-Pesa balance: {balance.balances ? Object.entries(balance.balances).map(([k, v]) => `${k} ${kes(v)}`).join(' · ') : balance.desc || balance.status}
        </p>
      )}
      {ledger && !ledger.checking && (
        <div className={ledger.ok ? 'admin-ok' : 'admin-todo'}>
          {ledger.ok ? (
            <span>
              <CheckCircle2 size={16} /> Ledger intact: {ledger.entries} entries, every hash and balance correct.
            </span>
          ) : (
            <>
              <strong>Ledger problems</strong>
              {ledger.problems.map((p) => (
                <span key={p} className="admin-muted">
                  {p}
                </span>
              ))}
            </>
          )}
        </div>
      )}

      <h3 className="section-label">Transactions</h3>
      <div className="admin-toolbar">
        <div className="panel-search shared-search">
          <Search size={16} />
          <input value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} placeholder="Reference (TX…), M-Pesa code or phone" />
        </div>
        <select className="admin-select" value={filter.kind} onChange={(e) => setFilter((f) => ({ ...f, kind: e.target.value }))} aria-label="Kind">
          <option value="">All kinds</option>
          {Object.entries(KIND).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select className="admin-select" value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value }))} aria-label="Status">
          <option value="">Any status</option>
          {['completed', 'processing', 'pending', 'review', 'failed'].map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Kind</th>
              <th>Who</th>
              <th>Amount</th>
              <th>Fee</th>
              <th>M-Pesa charge</th>
              <th>Reference</th>
              <th>M-Pesa receipt</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {list?.map((t) => (
              <tr key={t.id} className={t.status === 'review' ? 'clickable' : ''} onClick={() => t.status === 'review' && setDialog({ resolve: t })}>
                <td>{formatListTime(t.createdAt)}</td>
                <td>{KIND[t.kind]}</td>
                <td>
                  {t.user && (
                    <button className="link-btn" onClick={(e) => (e.stopPropagation(), openUser(t.user.id))}>
                      {t.user.name}
                    </button>
                  )}
                  {t.toUser && (
                    <>
                      {' → '}
                      <button className="link-btn" onClick={(e) => (e.stopPropagation(), openUser(t.toUser.id))}>
                        {t.toUser.name}
                      </button>
                    </>
                  )}
                  {t.phone && <span className="admin-muted"> {t.phone}</span>}
                </td>
                <td>{kes(t.amount)}</td>
                <td>{t.fee ? kes(t.fee) : '–'}</td>
                <td className={t.mpesaCost > (t.fee || 0) && ['withdrawal', 'group_withdrawal'].includes(t.kind) ? 'admin-neg' : ''}>{t.mpesaCost != null ? kes(t.mpesaCost) : '–'}</td>
                <td className="admin-ref">{t.ref || '–'}</td>
                <td>
                  {t.receipt || '–'}
                  {t.nameMismatch && (
                    <span className="admin-badge alert" title={`M-Pesa name: ${t.receiverName}`}>
                      name differs
                    </span>
                  )}
                </td>
                <td>
                  <span className={`admin-badge ${STATUS_TONE[t.status] || ''}`} title={t.resultDesc || t.reviewReason || ''}>
                    {t.status === 'review' ? 'check' : t.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list?.length === 0 && <p className="panel-empty">No transactions.</p>}
      </div>

      {dialog === 'commission' && <CommissionDialog available={b.commission} onClose={(ok) => (setDialog(null), ok && (loadSummary(), loadList()))} />}
      {dialog === 'settings' && <SettingsDialog current={s.settings} onClose={(ok) => (setDialog(null), ok && loadSummary())} />}
      {dialog === 'reports' && <ReportDialog onClose={() => setDialog(null)} />}
      {dialog === 'statement' && <StatementCheckDialog onClose={() => setDialog(null)} />}
      {dialog?.resolve && <ResolveDialog txn={dialog.resolve} onClose={(ok) => (setDialog(null), ok && (loadSummary(), loadList()))} />}
    </div>
  );
}
