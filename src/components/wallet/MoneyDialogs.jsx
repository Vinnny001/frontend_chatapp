import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, Smartphone, UserRound, XCircle } from 'lucide-react';
import Modal from '../common/Modal.jsx';
import PinInput from './PinInput.jsx';
import { enableBiometric as enableBiometricOnPhone } from '../../lib/biometric.js';
import { formatKes, useWallet, withdrawalFee } from '../../store/wallet.js';
import { toast, useUI } from '../../store/ui.js';
import { useChat } from '../../store/chat.js';

const toInt = (v) => Math.floor(Number(String(v).replace(/[^\d]/g, '')) || 0);

/** Waits for a transaction to finish (the server says so; the wallet event also nudges it). */
function useTxnResult(txnId) {
  const [txn, setTxn] = useState(null);
  const tries = useRef(0);
  useEffect(() => {
    if (!txnId) return undefined;
    tries.current = 0;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        await useWallet.getState().loadTransactions();
        const t = useWallet.getState().transactions?.find((x) => x.id === txnId);
        if (t) setTxn(t);
        if (t && !['pending', 'processing'].includes(t.status)) return;
      } catch {
        /* keep trying */
      }
      if (++tries.current < 60) setTimeout(tick, 3000);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [txnId]);
  return txn;
}

function Waiting({ txn, waitingText, doneText, failedText, onClose }) {
  const status = txn?.status;
  const done = status === 'completed';
  const failed = status === 'failed';
  return (
    <div className="money-result">
      {done ? <CheckCircle2 size={44} className="ok" /> : failed ? <XCircle size={44} className="bad" /> : <Loader2 size={44} className="spin" />}
      <p>{done ? doneText : failed ? `${failedText}${txn.resultDesc ? `: ${txn.resultDesc}` : ''}` : waitingText}</p>
      {txn?.receipt && <p className="hint">M-Pesa code {txn.receipt}</p>}
      {status === 'review' && <p className="hint">M-Pesa hasn’t confirmed it yet. We’re checking; the money is safe either way.</p>}
      <button className="btn btn-primary" onClick={onClose}>
        {done || failed ? 'Done' : 'Close (it carries on)'}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- fee table

/** ChatApp's withdrawal fees by amount, like M-Pesa's table (tap to open). */
export function FeeTable({ fees, highlight, open: startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const table = fees?.table || [];
  if (fees?.mode === 'percent') {
    return (
      <p className="hint">
        Withdrawal fee: free below {formatKes(fees.freeBelow)}; from {formatKes(fees.freeBelow)}, {(fees.rate * 100).toLocaleString()}% (at least {formatKes(fees.min)}).
      </p>
    );
  }
  if (!table.length) return null;
  const found = highlight ? table.findIndex((b) => highlight <= b.upTo) : -1;
  const row = highlight && found < 0 ? table.length - 1 : found;
  return (
    <div className="fee-table">
      <button type="button" className="link-btn" onClick={() => setOpen((x) => !x)}>
        {open ? 'Hide' : 'See'} withdrawal fees · free below {formatKes(fees.freeBelow)}
      </button>
      {open && (
        <table>
          <thead>
            <tr>
              <th>Amount (KES)</th>
              <th>Fee</th>
            </tr>
          </thead>
          <tbody>
            {table.map((b, i) => (
              <tr key={b.upTo} className={i === row ? 'on' : ''}>
                <td>
                  {(i ? table[i - 1].upTo + 1 : 1).toLocaleString()} – {b.upTo.toLocaleString()}
                </td>
                <td>{b.fee ? formatKes(b.fee) : 'Free'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && fees.includesMpesa && <p className="hint">The fee includes what M-Pesa charges to send the money to you.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- top up

export function TopUpDialog({ onClose }) {
  const wallet = useWallet((s) => s.wallet);
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState(wallet?.phone || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [txnId, setTxnId] = useState(null);
  const key = useRef(useWallet.getState().newKey());
  const txn = useTxnResult(txnId);
  const amt = toInt(amount);
  const { topupMin, topupMax } = wallet.limits;

  async function submit() {
    setError('');
    setBusy(true);
    try {
      const r = await useWallet.getState().topUp(amt, phone, key.current);
      setTxnId(r.txn.id);
    } catch (e) {
      setError(e.message);
      key.current = useWallet.getState().newKey();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Top up with M-Pesa" onClose={onClose}>
      {txnId ? (
        <Waiting
          txn={txn}
          waitingText={`Check your phone (${phone}) and enter your M-Pesa PIN to pay ${formatKes(amt)}.`}
          doneText={`${formatKes(amt)} added to your wallet.`}
          failedText="Top-up not completed"
          onClose={onClose}
        />
      ) : (
        <div className="money-form">
          <label className="admin-field">
            <span>Amount (KES)</span>
            <input className="money-amount" inputMode="numeric" value={amount} placeholder="0" autoFocus onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          <div className="money-chips">
            {[100, 500, 1000, 2000].map((v) => (
              <button key={v} type="button" className="chip" onClick={() => setAmount(String(v))}>
                {v.toLocaleString()}
              </button>
            ))}
          </div>
          <label className="admin-field">
            <span>M-Pesa number to pay from</span>
            <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <p className="hint">
            <Smartphone size={14} /> You’ll get an M-Pesa prompt on that phone.
          </p>
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-primary" disabled={busy || amt < topupMin || amt > topupMax} onClick={submit}>
            {busy ? 'Sending prompt…' : amt ? `Top up ${formatKes(amt)}` : 'Top up'}
          </button>
          <p className="hint">
            {formatKes(topupMin)} to {formatKes(topupMax)}
          </p>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- send

/** Sends money to `peer` ({ id, name }): amount → confirm the name → PIN. Free. */
export function SendMoneyDialog({ peer, conversationId, onClose }) {
  const wallet = useWallet((s) => s.wallet);
  const [recipient, setRecipient] = useState(null);
  const [step, setStep] = useState('amount');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(useWallet.getState().newKey());
  const amt = toInt(amount);

  useEffect(() => {
    if (!wallet) useWallet.getState().load().catch(() => {});
  }, [wallet]);
  useEffect(() => {
    if (!wallet?.optedIn) return;
    useWallet
      .getState()
      .recipient(peer.id)
      .then(setRecipient, (e) => setError(e.message));
  }, [peer.id, wallet?.optedIn]);

  if (wallet && !wallet.optedIn) {
    return (
      <Modal title="Send money" onClose={onClose}>
        <div className="money-result">
          <p>Turn on payments to send money to {peer.name}. It’s free to send to anyone on ChatApp.</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              onClose();
              useUI.getState().openPanel('wallet');
            }}
          >
            Turn on payments
          </button>
        </div>
      </Modal>
    );
  }

  if (recipient && !recipient.optedIn) {
    return (
      <Modal title="Send money" onClose={onClose}>
        <div className="money-result">
          <UserRound size={40} />
          <p>
            <strong>{peer.name} hasn’t turned on payments yet.</strong>
          </p>
          <p className="hint">Money is never held for someone who hasn’t. Invite them to turn it on.</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              if (conversationId) {
                useChat.getState().setComposer(conversationId, { draft: 'I’d like to send you money on ChatApp. To receive it, open ChatApp → menu ⋮ → Wallet → Turn on payments.', prefilledAt: Date.now() });
              }
              onClose();
            }}
          >
            Invite {peer.name}
          </button>
        </div>
      </Modal>
    );
  }

  async function send(proof) {
    setError('');
    setBusy(true);
    try {
      await useWallet.getState().send(peer.id, amt, note.trim(), proof || pin, key.current);
      toast(`Sent ${formatKes(amt)} to ${recipient.name}`);
      useWallet.getState().refresh();
      onClose();
    } catch (e) {
      setError(e.message);
      setPin('');
      if (e.code !== 'wrong_pin') key.current = useWallet.getState().newKey();
    } finally {
      setBusy(false);
    }
  }

  const tooMuch = wallet && amt > wallet.balance;
  return (
    <Modal title={`Send money to ${peer.name}`} onClose={onClose}>
      {!wallet || !recipient ? (
        error ? <p className="form-error">{error}</p> : <p className="panel-empty">Loading…</p>
      ) : step === 'amount' ? (
        <div className="money-form">
          <p className="hint">Balance {formatKes(wallet.balance)} · sending is free</p>
          <label className="admin-field">
            <span>Amount (KES)</span>
            <input className="money-amount" inputMode="numeric" value={amount} placeholder="0" autoFocus onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          <label className="admin-field">
            <span>Note (optional, shown in the chat)</span>
            <input value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Lunch" />
          </label>
          {tooMuch && <p className="form-error">That’s more than your balance. Top up first.</p>}
          {amt > wallet.limits.sendMax && <p className="form-error">Up to {formatKes(wallet.limits.sendMax)} per payment.</p>}
          <button className="btn btn-primary" disabled={!amt || tooMuch || amt > wallet.limits.sendMax} onClick={() => setStep('confirm')}>
            Continue
          </button>
        </div>
      ) : (
        <div className="money-form">
          <div className="money-confirm">
            <span className="hint">You’re sending</span>
            <strong className="money-big">{formatKes(amt)}</strong>
            <span className="hint">to</span>
            <strong>{recipient.name}</strong>
            <span className="hint">{recipient.phone} · free</span>
            {note.trim() && <span className="money-note">“{note.trim()}”</span>}
          </div>
          <p className="hint">Check the name. Payments are final once sent.</p>
          <PinInput value={pin} onChange={setPin} autoFocus onEnter={() => send()} autoPrompt onFingerprint={send} fingerprintTitle={`Send ${formatKes(amt)}`} />
          {error && <p className="form-error">{error}</p>}
          <div className="admin-actions">
            <button className="btn btn-ghost" onClick={() => setStep('amount')} disabled={busy}>
              Back
            </button>
            <button className="btn btn-primary" onClick={() => send()} disabled={busy || pin.length !== 6}>
              {busy ? 'Sending…' : `Send ${formatKes(amt)}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- withdraw

export function WithdrawDialog({ onClose, onTopUp, onSetNumber }) {
  const wallet = useWallet((s) => s.wallet);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [txnId, setTxnId] = useState(null);
  const key = useRef(useWallet.getState().newKey());
  const txn = useTxnResult(txnId);
  const amt = toInt(amount);
  const fee = withdrawalFee(amt, wallet.fees);
  const d = wallet.destination;

  async function submit(proof) {
    setError('');
    setBusy(true);
    try {
      const r = await useWallet.getState().withdraw(amt, proof || pin, key.current);
      setTxnId(r.txn.id);
      useWallet.getState().refresh();
    } catch (e) {
      setError(e.message);
      setPin('');
      if (e.code !== 'wrong_pin') key.current = useWallet.getState().newKey();
    } finally {
      setBusy(false);
    }
  }

  let blocker = null;
  if (!d) blocker = { text: 'Add the M-Pesa number withdrawals go to (in your own name).', action: 'Add my number', run: onSetNumber };
  else if (d.holdUntil) blocker = { text: `Your new number can receive withdrawals from ${new Date(d.holdUntil).toLocaleString()}. (A changed number waits 24 hours, to protect you.)` };

  return (
    <Modal title="Withdraw to M-Pesa" onClose={onClose}>
      {txnId ? (
        <Waiting
          txn={txn}
          waitingText={`Sending ${formatKes(amt)} to ${d?.phone}…`}
          doneText={`${formatKes(amt)} sent to ${d?.phone}.`}
          failedText="Withdrawal failed. The money is back in your wallet"
          onClose={onClose}
        />
      ) : blocker ? (
        <div className="money-result">
          <p>{blocker.text}</p>
          {blocker.run && (
            <button
              className="btn btn-primary"
              onClick={() => {
                onClose();
                blocker.run();
              }}
            >
              {blocker.action}
            </button>
          )}
        </div>
      ) : (
        <div className="money-form">
          <p className="hint">
            To {d.phone} · balance {formatKes(wallet.balance)}
          </p>
          <label className="admin-field">
            <span>Amount you receive (KES)</span>
            <input className="money-amount" inputMode="numeric" value={amount} placeholder="0" autoFocus onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          {wallet.maxWithdrawal > 0 && (
            <button type="button" className="link-btn" onClick={() => setAmount(String(wallet.maxWithdrawal))}>
              Withdraw all ({formatKes(wallet.maxWithdrawal)})
            </button>
          )}
          {amt > 0 && (
            <div className="money-breakdown">
              <span>You receive</span>
              <strong>{formatKes(amt)}</strong>
              <span>ChatApp fee</span>
              <strong>{fee ? formatKes(fee) : 'Free'}</strong>
              <span>Taken from your wallet</span>
              <strong>{formatKes(amt + fee)}</strong>
            </div>
          )}
          <FeeTable fees={wallet.fees} highlight={amt} />
          {amt + fee > wallet.balance && amt > 0 && <p className="form-error">Not enough money: {formatKes(amt + fee)} needed.</p>}
          <PinInput value={pin} onChange={setPin} onEnter={() => submit()} onFingerprint={amt >= wallet.limits.withdrawMin && amt <= wallet.limits.withdrawMax && amt + fee <= wallet.balance ? submit : undefined} fingerprintTitle={`Withdraw ${formatKes(amt)}`} />
          {error && <p className="form-error">{error}</p>}
          <button
            className="btn btn-primary"
            disabled={busy || amt < wallet.limits.withdrawMin || amt > wallet.limits.withdrawMax || amt + fee > wallet.balance || pin.length !== 6}
            onClick={() => submit()}
          >
            {busy ? 'Withdrawing…' : amt ? `Withdraw ${formatKes(amt)}` : 'Withdraw'}
          </button>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- PIN and number

export function ChangePinDialog({ onClose }) {
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setError('');
    setBusy(true);
    try {
      await useWallet.getState().changePin(current, pin, again);
      toast('PIN changed');
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Change PIN"
      onClose={onClose}
      footer={
        <button className="btn btn-primary" onClick={save} disabled={busy || current.length !== 6 || pin.length !== 6 || again.length !== 6}>
          Change PIN
        </button>
      }
    >
      <PinInput label="Current PIN" value={current} onChange={setCurrent} autoFocus />
      <PinInput label="New PIN" value={pin} onChange={setPin} />
      <PinInput label="New PIN again" value={again} onChange={setAgain} onEnter={save} />
      {error && <p className="form-error">{error}</p>}
    </Modal>
  );
}

export function DestinationDialog({ onClose }) {
  const wallet = useWallet((s) => s.wallet);
  const [phone, setPhone] = useState(wallet.destination?.phone || wallet.phone || '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setError('');
    setBusy(true);
    try {
      await useWallet.getState().setDestination(phone, pin);
      toast('Withdrawal number saved');
      onClose();
    } catch (e) {
      setError(e.message);
      setPin('');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Withdrawal number"
      onClose={onClose}
      footer={
        <button className="btn btn-primary" onClick={save} disabled={busy || pin.length !== 6}>
          Save
        </button>
      }
    >
      <p className="hint">An M-Pesa number in your own name. A changed number can receive withdrawals 24 hours later, and only after you’ve topped up once from it.</p>
      <label className="admin-field">
        <span>M-Pesa number</span>
        <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      <PinInput value={pin} onChange={setPin} onEnter={save} />
      {error && <p className="form-error">{error}</p>}
    </Modal>
  );
}

// ---------------------------------------------------------------- fingerprint (BIO-*)

/** Turns fingerprint confirmation on for this phone. The PIN is always needed for this (BIO-06). */
export function FingerprintDialog({ userId, onClose }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function enable() {
    setError('');
    setBusy(true);
    try {
      await enableBiometricOnPhone(userId, pin);
      await useWallet.getState().load();
      toast('Fingerprint is on');
      onClose();
    } catch (e) {
      setError(e.message);
      setPin('');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Turn on fingerprint" onClose={onClose}>
      <div className="money-form">
        <p className="hint">Confirm payments, approvals and terminations with your fingerprint instead of typing your PIN. Your PIN always still works, and is still needed to change your PIN or withdrawal number.</p>
        <p className="hint">Your fingerprint never leaves this phone. ChatApp only learns that it matched.</p>
        <PinInput value={pin} onChange={setPin} autoFocus onEnter={enable} />
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || pin.length !== 6} onClick={enable}>
          {busy ? 'Turning on…' : 'Turn on'}
        </button>
      </div>
    </Modal>
  );
}
