import { create } from 'zustand';
import { api } from '../lib/api.js';
import { toast } from './ui.js';

// The wallet as the app sees it. The server owns the money: this only shows what the server
// says and asks it to act (every money action carries a fresh idempotency key, kept for its
// retries, so a double tap or a retry never pays twice).

export const formatKes = (n) => `KES ${Number(n || 0).toLocaleString('en-KE')}`;
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** POST with an idempotency key (the same key for this action's retries). */
function money(path, body, key) {
  return api(path, { method: 'POST', body, headers: { 'Idempotency-Key': key } });
}

// Hide amounts (balance and activity): kept on this phone until the person changes it, even
// after the app closes or they sign out (cleared only with the app's data, e.g. uninstalling).
const HIDE_KEY = 'chatapp.wallet.hideAmounts';
const savedHide = () => {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
};

export const useWallet = create((set, get) => ({
  hideAmounts: savedHide(),
  toggleHideAmounts() {
    const next = !get().hideAmounts;
    try {
      localStorage.setItem(HIDE_KEY, next ? '1' : '0');
    } catch {
      /* private mode: just for now */
    }
    set({ hideAmounts: next });
  },
  wallet: null, // { optedIn, balance, destination, fees, limits, … }
  loading: false,
  transactions: null,
  hasMore: false,

  async load() {
    set({ loading: true });
    try {
      const { wallet } = await api('/api/wallet');
      set({ wallet });
      return wallet;
    } finally {
      set({ loading: false });
    }
  },

  async loadTransactions({ more = false } = {}) {
    const list = get().transactions || [];
    const before = more && list.length ? `?before=${encodeURIComponent(list[list.length - 1].createdAt)}` : '';
    const { transactions, hasMore } = await api(`/api/wallet/transactions${before}`);
    set({ transactions: more ? [...list, ...transactions] : transactions, hasMore });
  },

  refresh() {
    if (!get().wallet) return;
    get().load().catch(() => {});
    if (get().transactions) get().loadTransactions().catch(() => {});
  },

  async optIn(body) {
    const { wallet } = await api('/api/wallet/opt-in', { method: 'POST', body });
    set({ wallet, transactions: [] });
    return wallet;
  },

  newKey,
  topUp: (amount, phone, key = newKey()) => money('/api/wallet/topup', { amount, phone }, key),
  send: (to, amount, note, pin, key = newKey()) => money('/api/wallet/send', { to, amount, note, pin }, key),
  withdraw: (amount, pin, key = newKey()) => money('/api/wallet/withdraw', { amount, pin }, key),
  recipient: (userId) => api(`/api/wallet/recipient/${userId}`).then((r) => r.recipient),
  async changePin(currentPin, pin, pinConfirm) {
    await api('/api/wallet/pin', { method: 'POST', body: { currentPin, pin, pinConfirm } });
  },
  async setDestination(phone, pin) {
    const { wallet } = await api('/api/wallet/destination', { method: 'PATCH', body: { phone, pin } });
    set({ wallet });
  },

  /** "wallet:update" from the server: the balance changed (and why). */
  onUpdate(p) {
    if (get().wallet?.optedIn) set((s) => ({ wallet: { ...s.wallet, balance: p.balance } }));
    get().refresh();
    if (p.toppedUp) toast(`Top-up received: ${formatKes(p.toppedUp.amount)}`);
    if (p.topupFailed) toast(`Top-up not completed${p.topupFailed.reason ? `: ${p.topupFailed.reason}` : ''}`, 'error');
    if (p.paid) toast(`${formatKes(p.paid.amount)} sent to your M-Pesa${p.paid.receipt ? ` · ${p.paid.receipt}` : ''}`);
    if (p.failed) toast(`Withdrawal of ${formatKes(p.failed.amount)} failed. The money is back in your wallet.`, 'error');
  },

  reset: () => set({ wallet: null, transactions: null }),
}));

/** The fee for withdrawing `amount` (same rule as the server, which decides). */
export function withdrawalFee(amount, fees) {
  if (!fees || !amount) return 0;
  if (fees.mode === 'percent') return amount < fees.freeBelow ? 0 : Math.max(fees.min, Math.ceil(amount * fees.rate));
  if (!fees.table?.length) return 0;
  return (fees.table.find((b) => amount <= b.upTo) || fees.table[fees.table.length - 1]).fee;
}
