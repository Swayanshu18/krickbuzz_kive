/** Wicket alerts through Web Push. */
import { useEffect, useState } from 'react';
import { api } from './api.ts';

export const alertsSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function useAlerts() {
  const [on, setOn] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!alertsSupported) return;
    void navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()).then((s) => setOn(!!s)).catch(() => {});
  }, []);
  const toggle = async () => {
    setBusy(true);
    setMessage('');
    try {
      const registration = await navigator.serviceWorker.ready;
      const current = await registration.pushManager.getSubscription();
      if (current) {
        await api('/matches/demo/push', { method: 'DELETE', body: { endpoint: current.endpoint } });
        await current.unsubscribe();
        setOn(false);
      } else if ((await Notification.requestPermission()) !== 'granted') {
        setMessage('Allow notifications for this site in your browser to get wicket alerts.');
      } else {
        const { publicKey } = await api<{ publicKey: string }>('/push/key');
        const s = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
        const { endpoint, keys } = s.toJSON();
        await api('/matches/demo/push', { body: { endpoint, keys } });
        setOn(true);
      }
    } catch { setMessage('Wicket alerts could not be changed. Try again.'); } finally { setBusy(false); }
  };
  return { on, message, busy, toggle };
}
