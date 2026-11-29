import { useMemo, useSyncExternalStore } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { Toast, ToastRegion } from '@/lib/ui/Toast.jsx';

// Feed's post-action feedback, on the shared Toast. A tiny module store so the
// workspace provider, Paper, Headlines and the offline button can show a toast
// without a Mantine notification root. A toast is {id, tone, title, message,
// autoCloseMs}: every Feed toast is role="alert", as the Mantine notifications it
// replaced were (an Undo or offline notice is announced assertively). `message` may
// be an element (the Undo button), and showing an
// existing id updates that toast in place. Mantine defaults are kept: 4s
// auto-close (paused while hovered or focused by Toast), newest on top, five at once.
export const FEED_TOAST_MS = 4000;
export const FEED_TOAST_LIMIT = 5;
export const FEED_TOAST_REGION = 'Feed notifications';

let toasts = [];
let sequence = 0;
const listeners = new Set();
const emit = () => listeners.forEach(listener => listener());

/** Show (or, with an existing `id`, update) a toast. Returns its id. */
export function showFeedToast({ id, tone = 'info', title, message, autoCloseMs = FEED_TOAST_MS } = {}) {
  const key = id ?? `feed-toast-${++sequence}`;
  const next = { id: key, tone, title, message, autoCloseMs };
  const index = toasts.findIndex(toast => toast.id === key);
  toasts = index >= 0
    ? toasts.map((toast, i) => (i === index ? next : toast))
    : [...toasts, next].slice(-FEED_TOAST_LIMIT);
  emit();
  return key;
}

export function hideFeedToast(id) {
  if (!toasts.some(toast => toast.id === id)) return;
  toasts = toasts.filter(toast => toast.id !== id);
  emit();
}

export function clearFeedToasts() {
  if (!toasts.length) return;
  toasts = [];
  emit();
}

const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const snapshot = () => toasts;

// Toast restarts its countdown when `message` changes identity, so the body is
// memoized per toast: a newer toast arriving must not re-arm an older one's timer.
function FeedToastItem({ toast }) {
  const message = useMemo(() => (
    <>
      {toast.title ? <strong className="feed-toast__title">{toast.title}</strong> : null}
      {toast.message ? <div className="feed-toast__body">{toast.message}</div> : null}
    </>
  ), [toast]);
  return (
    <Toast tone={toast.tone} role="alert" autoCloseMs={toast.autoCloseMs} message={message}
      onAutoClose={() => hideFeedToast(toast.id)}>
      <Button bare className="feed-toast__close" aria-label="Dismiss notification"
        onClick={() => hideFeedToast(toast.id)}>×</Button>
    </Toast>
  );
}

/** Always mounted (the live region must exist before the first toast arrives). */
export function FeedToastHost() {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return (
    <ToastRegion label={FEED_TOAST_REGION}>
      {current.map(toast => <FeedToastItem key={toast.id} toast={toast} />)}
    </ToastRegion>
  );
}

export default FeedToastHost;
