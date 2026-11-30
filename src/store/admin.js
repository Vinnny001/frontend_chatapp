import { create } from 'zustand';
import { api } from '../lib/api.js';
import { onSupportUpdate } from '../lib/supportEvents.js';

// For admins: what's waiting to be looked at (open reports, support requests waiting for an
// answer). Shown as a badge on the menu; updated live when a report or request comes in.

const listeners = new Set();

/** "admin:update" from the server: the admin page's lists refresh. */
export function onAdminUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const useAdmin = create((set, get) => ({
  enabled: false, // signed in as an admin
  pending: { reports: 0, support: 0 },
  setEnabled(enabled) {
    set({ enabled, ...(!enabled && { pending: { reports: 0, support: 0 } }) });
    if (enabled) get().refresh();
  },
  async refresh() {
    if (!get().enabled) return;
    try {
      set({ pending: await api('/api/admin/pending') });
    } catch {
      /* not an admin, or offline */
    }
  },
}));

export function adminUpdated(payload) {
  useAdmin.getState().refresh();
  listeners.forEach((fn) => fn(payload));
}

onSupportUpdate(() => useAdmin.getState().refresh());
