import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Search, ShieldCheck, Wallet } from 'lucide-react';
import { api } from '../../lib/api.js';
import { formatListTime } from '../../lib/format.js';
import { toast } from '../../store/ui.js';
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

/** Fees and limits (password to save). */
function SettingsDialog({ current, onClose }) {
  const toText = (bands) => (bands || []).map((x) => `${x.upTo}: ${x.fee}`).join('\n');
  const [s, setS] = useState({ ...current, feeMode: current.feeMode || 'table', feeRatePct: String(+((current.feeRate ?? 0.015) * 100).toFixed(3)), feeText: toText(current.withdrawFees), payoutText: toText(current.payoutCosts), topupText: toText(current.topupCosts) });
  // "1500: 5" per line → [{ upTo: 1500, fee: 5 }]
  const parse = (text) =>
    text
      .split(/\n+/)
      .map((l) => l.replace(/[, ]/g, '').split(':'))
      .filter((x) => x[0])
      .map(([upTo, fee]) => ({ upTo: Number(upTo), fee: Number(fee) }));
  const [password, setPassword] = useState('');
  const field = (k, label, hint) => (
    <label className="admin-field">
      <span>
        {label}
        {hint && <small className="admin-muted"> · {hint}</small>}
      </span>
      <input inputMode="decimal" value={s[k]} onChange={(e) => setS((x) => ({ ...x, [k]: e.target.value }))} />
    </label>
  );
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
          withdrawFees: parse(s.feeText),
          topupMax: n('topupMax'),
          sendMax: n('sendMax'),
          sendDailyMax: n('sendDailyMax'),
          withdrawMax: n('withdrawMax'),
          withdrawDailyMax: n('withdrawDailyMax'),
          payoutCosts: parse(s.payoutText),
          topupCosts: parse(s.topupText),
          password,
        },
      });
      toast('Fees and limits saved');
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  return (
    <Modal
      title="Fees, limits and M-Pesa charges"
      onClose={() => onClose(false)}
      footer={
        <button className="btn btn-primary" onClick={save} disabled={!password}>
          Save
        </button>
      }
    >
      <p className="hint">Sending to another ChatApp user is always free. The fee applies to withdrawals (money leaving ChatApp).</p>
      <div className="admin-field">
        <span>Withdrawal fee rule (what users pay)</span>
        <div className="segmented">
          {[
            ['table', 'Table (ranges, like M-Pesa)'],
            ['percent', 'Percentage'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={s.feeMode === k ? 'active' : ''} onClick={() => setS((x) => ({ ...x, feeMode: k }))}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {s.feeMode === 'percent' && (
        <>
          {field('feeRatePct', 'Withdrawal fee (%)', 'e.g. 1.5')}
          {field('feeMin', 'Minimum fee (KES)')}
          {field('feeFreeBelow', 'Free below (KES)', 'withdrawals under this pay no fee')}
        </>
      )}
      <label className="admin-field" hidden={s.feeMode !== 'table'}>
        <span>
          Withdrawal fees
          <small className="admin-muted"> · one range per line, <code>up to: fee</code>, e.g. <code>99: 0</code> then <code>500: 7</code></small>
        </span>
        <textarea rows={11} value={s.feeText} onChange={(e) => setS((x) => ({ ...x, feeText: e.target.value }))} />
      </label>
      {field('topupMax', 'Largest top-up (KES)')}
      {field('sendMax', 'Largest send (KES)')}
      {field('sendDailyMax', 'Sends per day (KES)')}
      {field('withdrawMax', 'Largest withdrawal (KES)')}
      {field('withdrawDailyMax', 'Withdrawals per day (KES)')}
      <h4>What M-Pesa charges ChatApp</h4>
      <p className="hint">One band per line: <code>up to: charge</code>, e.g. <code>1500: 5</code>. Copy these from your paybill’s Safaricom tariff (your account manager has it). They’re used to show your real profit; they don’t change what users pay.</p>
      <label className="admin-field">
        <span>Payouts (B2C: withdrawals)</span>
        <textarea rows={5} value={s.payoutText} onChange={(e) => setS((x) => ({ ...x, payoutText: e.target.value }))} />
      </label>
      <label className="admin-field">
        <span>Top-ups (leave empty if customers pay the paybill charge)</span>
        <textarea rows={3} value={s.topupText} onChange={(e) => setS((x) => ({ ...x, topupText: e.target.value }))} />
      </label>
      <label className="admin-field">
        <span>Your password (to confirm)</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      </label>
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
        <button className="btn btn-ghost" onClick={verify} disabled={ledger?.checking}>
          <ShieldCheck size={16} /> {ledger?.checking ? 'Checking…' : 'Check the ledger'}
        </button>
      </div>
      <p className="hint">
        Withdrawal fees: {s.settings.feeMode === 'percent' ? `free below ${kes(s.settings.feeFreeBelow)}, then ${+(s.settings.feeRate * 100).toFixed(3)}% (at least ${kes(s.settings.feeMin)})` : s.settings.withdrawFees.map((x, i) => `${(i ? s.settings.withdrawFees[i - 1].upTo + 1 : 1).toLocaleString()}–${x.upTo.toLocaleString()}: ${x.fee ? kes(x.fee) : 'free'}`).join(' · ')}. Sends between ChatApp users are free.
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
          <input value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} placeholder="M-Pesa code or phone" />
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
              <th>M-Pesa</th>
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
      {dialog?.resolve && <ResolveDialog txn={dialog.resolve} onClose={(ok) => (setDialog(null), ok && (loadSummary(), loadList()))} />}
    </div>
  );
}
