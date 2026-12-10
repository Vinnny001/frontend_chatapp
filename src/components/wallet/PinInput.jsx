import { useEffect, useRef, useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { biometricStatus, confirmWithFingerprint, localKeyId } from '../../lib/biometric.js';
import { useAuth } from '../../store/auth.js';
import { useWallet } from '../../store/wallet.js';
import { toast } from '../../store/ui.js';

/**
 * The 6-digit transaction PIN: digits only, shown as dots. With `onFingerprint`, and fingerprint
 * turned on for this phone, it also offers "Use fingerprint" (BIO-05): the proof it gets goes to
 * the server instead of the PIN. The PIN always stays available.
 */
export default function PinInput({ value, onChange, label = 'PIN', autoFocus, onEnter, id, onFingerprint, fingerprintTitle, autoPrompt = false }) {
  const ref = useRef(null);
  const userId = useAuth((s) => s.user?.id);
  const wallet = useWallet((s) => s.wallet);
  const [canUse, setCanUse] = useState(false);
  const [busy, setBusy] = useState(false);
  const tried = useRef(false);

  useEffect(() => {
    if (!onFingerprint || !userId || !localKeyId(userId, wallet)) return setCanUse(false);
    biometricStatus().then((s) => setCanUse(s.available));
  }, [!!onFingerprint, userId, wallet]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runFingerprint() {
    setBusy(true);
    try {
      const proof = await confirmWithFingerprint(userId, { title: fingerprintTitle || 'Confirm with fingerprint' });
      await onFingerprint(proof);
    } catch (e) {
      if (e.code === 'invalidated' || e.code === 'no_key') {
        setCanUse(false);
        toast('A fingerprint was added or removed on this phone, so fingerprint is off. Use your PIN, then turn it on again in Wallet.', 'error');
      } else if (e.code === 'lockout') toast('Too many tries. Use your PIN.', 'error');
      else if (e.code !== 'cancelled') toast(e.message, 'error');
      ref.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  // On a confirm screen (autoPrompt) the fingerprint prompt opens by itself once; the PIN stays as fallback.
  useEffect(() => {
    if (canUse && autoPrompt && !tried.current) {
      tried.current = true;
      runFingerprint();
    }
  }, [canUse]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (autoFocus && !canUse) ref.current?.focus();
  }, [autoFocus, canUse]);

  return (
    <label className="pin-field">
      <span>{label}</span>
      <input
        ref={ref}
        id={id}
        className="pin-input"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={value}
        placeholder="••••••"
        aria-label={label}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        onKeyDown={(e) => e.key === 'Enter' && value.length === 6 && onEnter?.()}
      />
      {canUse && (
        <button
          type="button"
          className="btn btn-ghost pin-fingerprint"
          disabled={busy}
          onClick={(e) => {
            e.preventDefault();
            runFingerprint();
          }}
        >
          <Fingerprint size={18} /> {busy ? 'Waiting for fingerprint…' : 'Use fingerprint'}
        </button>
      )}
    </label>
  );
}
