import { Capacitor, registerPlugin } from '@capacitor/core';
import { api } from './api.js';

// Fingerprint confirmation for payments (spec 5.2). The phone's own prompt unlocks a key kept
// in its keystore; we sign the server's one-time challenge with it. The fingerprint never leaves
// the phone. On the web (no fingerprint sensor ChatApp can use) it's "Not available".

const Biometric = registerPlugin('Biometric');
const native = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Biometric');
const keyStore = (userId) => `chatapp.wallet.bioKey.${userId}`;
const alias = (userId) => `chatapp-wallet-${userId}`;

/** { available, reason }: no_hardware | none_enrolled | unavailable | web */
export async function biometricStatus() {
  if (!native) return { available: false, reason: 'web' };
  try {
    return await Biometric.status();
  } catch {
    return { available: false, reason: 'unavailable' };
  }
}

/** This phone's keyId, if fingerprint is on here (and the server still knows it). */
export function localKeyId(userId, wallet) {
  const id = localStorage.getItem(keyStore(userId));
  if (!id) return null;
  if (wallet?.biometricKeys && !wallet.biometricKeys.some((k) => k.keyId === id)) return null;
  return id;
}

/** Turns fingerprint on for this phone; needs the PIN (BIO-06). */
export async function enableBiometric(userId, pin) {
  const { publicKey } = await Biometric.createKey({ alias: alias(userId) });
  const label = navigator.userAgent.match(/Android[^;)]*;\s*([^;)]+)/)?.[1]?.trim() || 'Phone';
  const { keyId } = await api('/api/wallet/biometric', { method: 'PUT', body: { pin, publicKey, label } });
  localStorage.setItem(keyStore(userId), keyId);
  return keyId;
}

export async function disableBiometric(userId) {
  const keyId = localStorage.getItem(keyStore(userId));
  localStorage.removeItem(keyStore(userId));
  await Biometric.deleteKey({ alias: alias(userId) }).catch(() => {});
  if (keyId) await api('/api/wallet/biometric', { method: 'PUT', body: { enable: false, keyId } }).catch(() => {});
}

/**
 * Shows the fingerprint prompt and returns a proof to send instead of the PIN:
 * { keyId, challenge, signature }. Throws with .code: cancelled | lockout | invalidated | failed.
 * "invalidated" (a fingerprint was added on the phone) turns it off here: on again needs the PIN.
 */
export async function confirmWithFingerprint(userId, { title = 'Confirm payment', subtitle = '' } = {}) {
  const keyId = localStorage.getItem(keyStore(userId));
  if (!keyId) throw Object.assign(new Error('Fingerprint isn’t on'), { code: 'off' });
  const { challenge } = await api('/api/wallet/biometric/challenge', { method: 'POST', body: {} });
  try {
    const { signature } = await Biometric.sign({ alias: alias(userId), payload: challenge, title, subtitle });
    return { keyId, challenge, signature };
  } catch (e) {
    if (e.code === 'invalidated' || e.code === 'no_key') await disableBiometric(userId);
    throw Object.assign(new Error(e.message || 'Fingerprint didn’t work'), { code: e.code || 'failed' });
  }
}
