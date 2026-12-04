import { useLayoutEffect, useRef } from 'react';

export default function SaveNotice({ issue, detail, saving }) {
  const noticeRef = useRef(null);
  useLayoutEffect(() => {
    if (!issue) return;
    const rung = noticeRef.current?.closest('.lang-rung');
    const retry = rung?.querySelector('[data-save-retry]');
    if (!retry) return;
    if (document.activeElement === document.body || document.activeElement === rung) retry.focus({ preventScroll: true });
    const viewport = rung.closest('.school-activity__content');
    if (!viewport) return;
    const remaining = viewport.getBoundingClientRect().bottom - retry.getBoundingClientRect().bottom;
    if (remaining < 8) viewport.scrollTop += 8 - remaining;
  }, [issue]);

  if (!issue) return null;
  return (
    <div className="lang-rung__save-notice" role={saving ? 'status' : 'alert'} ref={noticeRef}>
      <strong>{saving ? 'Saving this step…' : 'Couldn’t save this step'}</strong>
      <p>{issue.signIn && !saving ? 'Sign in again to save your work.' : detail}</p>
    </div>
  );
}
