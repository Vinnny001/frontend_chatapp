import { useSyncExternalStore } from 'react';
import { Network } from '@capacitor/network';

// Whether we're on mobile data or Wi-Fi, for the media auto-download rules.
// Browsers often can't tell; anything that isn't clearly "cellular" counts as Wi-Fi.
let type = 'unknown';
const listeners = new Set();
const update = (s) => {
  const before = connectionKind();
  type = s.connectionType;
  if (connectionKind() !== before) listeners.forEach((fn) => fn());
};

Network.getStatus().then(update).catch(() => {});
Network.addListener('networkStatusChange', update).catch(() => {});

/** 'cellular' | 'wifi' */
export const connectionKind = () => (type === 'cellular' ? 'cellular' : 'wifi');

/** React hook: the connection kind, re-rendering when the phone moves between Wi-Fi and mobile data. */
export function useConnectionKind() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    connectionKind
  );
}
