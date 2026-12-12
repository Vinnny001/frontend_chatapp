import { useState } from 'react';
import { ArrowLeft, CheckCircle2, Fingerprint, LockOpen, ShieldCheck, Wallet as WalletIcon } from 'lucide-react';
import { biometricStatus, enableBiometric } from '../../lib/biometric.js';
import { useAuth } from '../../store/auth.js';
import { formatKes, useWallet, withdrawalFee } from '../../store/wallet.js';
import { toast } from '../../store/ui.js';
import LegalPage, { LEGAL_TITLES } from './LegalPage.jsx';
import PinInput from './PinInput.jsx';
import { FeeTable } from './MoneyDialogs.jsx';

const STEPS = ['about', 'consent', 'identity', 'destination', 'pin', 'fingerprint', 'done'];
const CONSENTS = [
  ['tos', 'I accept the', 'tos'],
  ['agreement', 'I accept the', 'agreement'],
  ['privacy', 'I have read the', 'privacy', ', including that payment records are not end-to-end encrypted'],
  ['identity_check', 'I agree to have my identity checked (name and date of birth)'],
  ['data_processing', 'I agree to my data being processed to make payments'],
];

/** Same checks as the server (which decides): 6 digits, not 111111 or 123456. */
function pinProblem(pin) {
  if (!/^\d{6}$/.test(pin)) return 'The PIN must be 6 digits';
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return 'Don’t use the same digit six times';
  const step = d[1] - d[0];
  if (Math.abs(step) === 1 && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return 'Don’t use a run of digits like 123456';
  return null;
}

/**
 * Turning on payments (spec 5.1): what a wallet is → consent → identity → withdrawal number →
 * PIN → done. Nothing is pre-ticked; the legal links open the full page and come back with the
 * same boxes ticked and the same values typed (LEG-01, LEG-02).
 */
export default function OptInFlow({ wallet, onCancel, onDone }) {
  const [step, setStep] = useState('about');
  const [legal, setLegal] = useState(null); // the page open over the flow
  const [consents, setConsents] = useState({});
  const [form, setForm] = useState({ fullName: '', dateOfBirth: '', destination: 'own', pin: '', pinConfirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const optIn = useWallet((s) => s.optIn);
  const userId = useAuth((s) => s.user?.id);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const idx = STEPS.indexOf(step);
  const go = (s) => {
    setError('');
    setStep(s);
  };

  if (legal) return <LegalPage type={legal} onBack={() => setLegal(null)} />;

  function nextFromIdentity() {
    const name = form.fullName.trim();
    if (name.split(/\s+/).length < 2) return setError('Enter your full name as on your ID (at least two names)');
    const dob = new Date(form.dateOfBirth);
    const adult = new Date(dob);
    adult.setFullYear(adult.getFullYear() + 18);
    if (!form.dateOfBirth || Number.isNaN(+dob)) return setError('Enter your date of birth');
    if (adult > new Date()) return setError('You must be 18 or over to use payments');
    go('destination');
  }

  async function finish() {
    const problem = pinProblem(form.pin);
    if (problem) return setError(problem);
    if (form.pin !== form.pinConfirm) return setError('The two PINs don’t match');
    setBusy(true);
    setError('');
    try {
      await optIn({ ...form, fullName: form.fullName.trim(), consents, versions: { tos: '1.0', agreement: '1.0', privacy: '1.0' } });
      // BIO-01: offer fingerprint only if this phone has a sensor with a fingerprint on it.
      const bio = await biometricStatus();
      go(bio.available ? 'fingerprint' : 'done');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="optin">
      {step !== 'done' && step !== 'fingerprint' && (
        <div className="optin-top">
          <button className="icon-btn" onClick={() => (idx === 0 ? onCancel() : go(STEPS[idx - 1]))} aria-label="Back">
            <ArrowLeft size={20} />
          </button>
          <div className="optin-progress" aria-label={`Step ${idx + 1} of 5`}>
            {STEPS.slice(0, 5).map((s, i) => (
              <span key={s} className={i <= idx ? 'on' : ''} />
            ))}
          </div>
        </div>
      )}

      {step === 'about' && (
        <section className="optin-step">
          <WalletIcon size={40} className="optin-icon" />
          <h3>Your ChatApp wallet</h3>
          <ul className="optin-points">
            <li>
              Top up with M-Pesa and <strong>send money to anyone on ChatApp for free</strong>, right in your chat.
            </li>
            <li>
              Withdraw to your own M-Pesa number. Withdrawals below {formatKes(wallet.fees.freeBelow)} are free; above that a small fee ({formatKes(withdrawalFee(1000, wallet.fees))} on KES 1,000), always shown before you confirm.
              <FeeTable fees={wallet.fees} />
            </li>
            <li>
              Limits: {formatKes(wallet.limits.sendMax)} per payment, {formatKes(wallet.limits.sendDailyMax)} a day.
            </li>
            <li>A wallet is not a bank account and earns no interest.</li>
          </ul>
          <div className="optin-notice">
            <LockOpen size={18} />
            <p>
              <strong>Your chats stay end-to-end encrypted.</strong> Payment records are different: they are not end-to-end encrypted, so money can be accounted for and disputes resolved.
              A message you type yourself stays encrypted even if it mentions money.
            </p>
          </div>
          {!wallet.phoneEligible && <p className="form-error">Payments need a Kenyan Safaricom number on your account ({wallet.phone || 'none'}).</p>}
          <button className="btn btn-primary" disabled={!wallet.phoneEligible} onClick={() => go('consent')}>
            Continue
          </button>
        </section>
      )}

      {step === 'consent' && (
        <section className="optin-step">
          <h3>Before you turn on payments</h3>
          <p className="hint">Tick each box. Tap a document’s name to read it.</p>
          <div className="optin-consents">
            {CONSENTS.map(([key, before, doc, after]) => (
              <label key={key} className="optin-consent">
                <input type="checkbox" checked={!!consents[key]} onChange={(e) => setConsents((c) => ({ ...c, [key]: e.target.checked }))} />
                <span>
                  {before}{' '}
                  {doc && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={(e) => {
                        // Reading it never ticks or unticks the box (LEG-02).
                        e.preventDefault();
                        e.stopPropagation();
                        setLegal(doc);
                      }}
                    >
                      {LEGAL_TITLES[doc]}
                    </button>
                  )}
                  {after || ''}
                </span>
              </label>
            ))}
          </div>
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-primary" disabled={CONSENTS.some(([k]) => !consents[k])} onClick={() => go('identity')}>
            Continue
          </button>
        </section>
      )}

      {step === 'identity' && (
        <section className="optin-step">
          <h3>About you</h3>
          <p className="hint">Your name as on your ID. It must match your M-Pesa registered name.</p>
          <label className="admin-field">
            <span>Full name (as on ID)</span>
            <input value={form.fullName} maxLength={80} onChange={(e) => set('fullName')(e.target.value)} autoComplete="name" />
          </label>
          <label className="admin-field">
            <span>Date of birth</span>
            <input type="date" value={form.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={(e) => set('dateOfBirth')(e.target.value)} />
          </label>
          <p className="hint">
            <ShieldCheck size={14} /> No ID number needed. Only group money roles (officiating admin, treasurer, signatory) ask for ID verification.
          </p>
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-primary" onClick={nextFromIdentity}>
            Continue
          </button>
        </section>
      )}

      {step === 'destination' && (
        <section className="optin-step">
          <h3>Where withdrawals go</h3>
          <p className="hint">Withdrawals go only to an M-Pesa number in your own name.</p>
          {[
            ['own', `My number: ${wallet.phone}`, 'Withdrawals go straight to this number.'],
            ['later', 'Set later', 'You’ll be asked before your first withdrawal.'],
          ].map(([v, title, sub]) => (
            <label key={v} className={`admin-option ${form.destination === v ? 'active' : ''}`}>
              <input type="radio" name="dest" checked={form.destination === v} onChange={() => set('destination')(v)} />
              <span>
                <strong>{title}</strong>
                <small>{sub}</small>
              </span>
            </label>
          ))}
          <button className="btn btn-primary" onClick={() => go('pin')}>
            Continue
          </button>
        </section>
      )}

      {step === 'pin' && (
        <section className="optin-step">
          <h3>Set your transaction PIN</h3>
          <p className="hint">6 digits. You’ll enter it to send or withdraw money. ChatApp will never ask you for it.</p>
          <PinInput label="New PIN" value={form.pin} onChange={set('pin')} autoFocus />
          <PinInput label="Enter it again" value={form.pinConfirm} onChange={set('pinConfirm')} onEnter={finish} />
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-primary" onClick={finish} disabled={busy || form.pin.length !== 6 || form.pinConfirm.length !== 6}>
            {busy ? 'Turning on…' : 'Turn on payments'}
          </button>
        </section>
      )}

      {step === 'fingerprint' && (
        <section className="optin-step center">
          <Fingerprint size={48} className="optin-icon" />
          <h3>Use your fingerprint?</h3>
          <p className="hint">Confirm payments with your fingerprint instead of typing your PIN. Your PIN always still works. Your fingerprint never leaves this phone.</p>
          {error && <p className="form-error">{error}</p>}
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await enableBiometric(userId, form.pin);
                await useWallet.getState().load();
                go('done');
              } catch (e) {
                if (e.code !== 'cancelled') setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Turning on…' : 'Turn on fingerprint'}
          </button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => go('done')}>
            Not now
          </button>
        </section>
      )}

      {step === 'done' && (
        <section className="optin-step center">
          <CheckCircle2 size={48} className="optin-icon" />
          <h3>Payments are on</h3>
          <p className="hint">Top up with M-Pesa to start. Tap Top up, enter an amount, then enter your M-Pesa PIN on your phone.</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              toast('Payments are on');
              onDone();
            }}
          >
            Go to my wallet
          </button>
        </section>
      )}
    </div>
  );
}
