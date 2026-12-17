import { create } from 'zustand';
import { api, getApiToken } from '../lib/api.js';
import { API_URL } from '../lib/config.js';

// Group payments (harambee, chama, bill split) as the app sees them. The server decides every
// rule; this keeps each open group's money screen and asks the server to act.

const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const post = (path, body, key) => api(path, { method: 'POST', body, ...(key && { headers: { 'Idempotency-Key': key } }) });

export const useGroupFinance = create((set, get) => ({
  byConv: {}, // conversationId → the group's money screen (from the server)
  active: {}, // conversationId → number of active items ("3 active" in the chat list)
  options: null, // counties, group types, termination reasons, dispute types
  verification: null, // my ID verification for money roles
  sheet: null, // { conversationId, view? } when the group payments sheet is open
  dismissedVotes: {}, // vote ids whose popup was closed with Cancel this session

  async load(conversationId) {
    const { finance } = await api(`/api/group-finance/groups/${conversationId}`);
    set((s) => ({ byConv: { ...s.byConv, [conversationId]: finance }, active: { ...s.active, [conversationId]: finance.activeCount } }));
    return finance;
  },
  async loadActive() {
    const { active } = await api('/api/group-finance/active');
    set({ active });
  },
  async loadOptions() {
    if (get().options) return get().options;
    const options = await api('/api/group-finance/options');
    set({ options });
    return options;
  },
  async loadVerification() {
    const { verification } = await api('/api/group-finance/verification');
    set({ verification });
    return verification;
  },
  async saveVerification(body) {
    const { verification } = await api('/api/group-finance/verification', { method: 'PUT', body });
    set({ verification });
    return verification;
  },

  openSheet: (conversationId, view = null) => set({ sheet: { conversationId, view } }),
  closeSheet: () => set({ sheet: null }),
  dismissVote: (id) => set((s) => ({ dismissedVotes: { ...s.dismissedVotes, [id]: true } })),

  newKey,
  requestFinance: (id, body) => post(`/api/group-finance/groups/${id}/finance-request`, body),
  proposeRoles: (id, body) => post(`/api/group-finance/groups/${id}/roles`, body),
  createItem: (id, body) => post(`/api/group-finance/groups/${id}/items`, body),
  requestWithdrawal: (id, body, key) => post(`/api/group-finance/groups/${id}/withdrawals`, body, key),
  raiseDispute: (id, body) => post(`/api/group-finance/groups/${id}/disputes`, body),
  requestHistory: (id, reason) => post(`/api/group-finance/groups/${id}/history-requests`, { reason }),
  respondVote: (voteId, response) => post(`/api/group-finance/votes/${voteId}/respond`, { response }),
  acceptChama: (itemId) => post(`/api/group-finance/items/${itemId}/accept`, {}),
  contribute: (itemId, body, key) => post(`/api/group-finance/items/${itemId}/contribute`, body, key),
  terminate: (itemId, body) => post(`/api/group-finance/items/${itemId}/terminate`, body),
  decideWithdrawal: (id, decision, pin) => post(`/api/group-finance/withdrawals/${id}/decide`, { decision, pin }),
  // Move a harambee's or bill's money into the group wallet (the treasurer or the admin in charge asks, the other agrees).
  moveToWallet: (id, body) => post(`/api/group-finance/groups/${id}/withdrawals`, { ...body, destination: { kind: 'wallet' } }),
  decideHistory: (id, approve) => post(`/api/group-finance/history-requests/${id}/decide`, { approve }),
  // money roles changing hands (membership.js)
  stepDownToActing: (id) => post(`/api/group-finance/groups/${id}/lead/step-down`, {}),
  proposeHandover: (id, to) => post(`/api/group-finance/groups/${id}/handover`, { to }),
  respondHandover: (id, accept) => post(`/api/group-finance/groups/${id}/handover/respond`, { accept }),
  requestLeadExit: (id, body) => post(`/api/group-finance/groups/${id}/lead/exit`, body),
  requestRoleExit: (id, body) => post(`/api/group-finance/groups/${id}/roles/step-down`, body),
  requestRoleRemoval: (id, body) => post(`/api/group-finance/groups/${id}/roles/remove`, body),
  respondToDispute: (disputeId, body) => post(`/api/group-finance/disputes/${disputeId}/respond`, body),
  loadDepartures: () => api('/api/group-finance/departures'),

  /** "group-finance:update": something changed in a group; reload it if it's on screen. */
  onUpdate(p) {
    const id = p?.conversationId;
    if (id && get().byConv[id]) get().load(id).catch(() => {});
    else get().loadActive().catch(() => {});
  },

  reset: () => set({ byConv: {}, active: {}, verification: null, sheet: null, dismissedVotes: {} }),
}));

/** Uploads a private document (ID photo, selfie, evidence). Resolves to { id, name, mime, size }. */
export async function uploadPrivateDoc(file, purpose) {
  const form = new FormData();
  form.append('purpose', purpose);
  form.append('file', file, file.name || `${purpose}.jpg`);
  let res;
  try {
    res = await fetch(`${API_URL}/api/group-finance/documents`, { method: 'POST', headers: { Authorization: `Bearer ${getApiToken()}` }, body: form });
  } catch {
    throw new Error('Cannot reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Upload failed');
  return data.document;
}

export const ITEM_LABEL = { harambee: 'Harambee', chama: 'Chama', bill: 'Bill split' };
/** Where money can be paid from (the item types plus the group wallet). */
export const SOURCE_LABEL = { ...ITEM_LABEL, wallet: 'Group wallet' };
export const STATE_LABEL = {
  off: 'Payments off',
  member_vote: 'Members are voting',
  platform_review: 'Waiting for ChatApp review',
  active_locked: 'Payments on · withdrawals locked',
  active: 'Payments on',
};
