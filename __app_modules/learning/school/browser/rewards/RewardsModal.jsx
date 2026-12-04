import { useSchoolSurface } from '../portal/SchoolSurface.jsx';
import { SchoolDialog } from '../portal/SchoolDialogFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AppThemeProvider } from '#frontend/lib/ui/AppThemeProvider.jsx';
import CoinIcon from '../../../../../frontend/src/lib/icons/CoinIcon.jsx';
import RingIcon from '../../../../../frontend/src/lib/icons/RingIcon.jsx';
import ProfileAvatar from '../../../../../frontend/src/lib/identity/ProfileAvatar.jsx';
import GemGlyph, { glyphLook, glyphWords } from '../../../../../frontend/src/lib/economy/GemBoard/GemGlyph.jsx';
import AreaIcon from '../../../../../frontend/src/lib/economy/GemBoard/AreaIcon.jsx';
import { coinFigure } from '../../../../../frontend/src/lib/coins/coinFigure.js';
import '../../../../../frontend/src/lib/economy/GemBoard/GemBoard.scss';
import { schoolLog } from '../schoolLog.js';
import { pressDown } from '../shared/pressDown.js';
import './RewardsModal.scss';

const weekLabel = week => week ? new Date(`${week}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null;

function RewardTotal({ label, description, value, children }) {
  return (
    <div role="group" aria-label={description}>
      {children}
      <strong data-unavailable={value == null}>{value ?? 'Unavailable'}</strong>
      <span>{label}</span>
    </div>
  );
}

export default function RewardsModal({ learner, snapshot, onClose, onOpenBank = null, idleMs = 45_000 }) {
  const { overlayRoot } = useSchoolSurface();
  // Lock the whole prepared opening, even when a caller receives newer memory.
  const opening = useRef(null);
  if (opening.current?.learnerId !== learner.id) opening.current = {
    ...snapshot,
    learnerId: learner.id,
    gems: snapshot.gems.filter(row => ['lit', 'holding', 'streak'].includes(glyphLook(row.cell))),
  };
  const view = opening.current;
  const titleId = useId();
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const timer = useRef(null);
  const lastActivityLog = useRef(null);
  const noteActivity = () => {
    const now = Date.now();
    if (lastActivityLog.current == null || now - lastActivityLog.current >= 30_000) {
      lastActivityLog.current = now;
      schoolLog.selfService('board.rewards-activity', { learnerId: learner.id });
    }
    clearTimeout(timer.current);
    if (idleMs > 0) timer.current = setTimeout(() => closeRef.current?.(), idleMs);
  };

  useLayoutEffect(() => {
    if (overlayRoot) return undefined;
    const dialog = dialogRef.current;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close(); if (trigger?.isConnected) trigger.focus?.();
    };
  }, [view, overlayRoot]);
  useEffect(() => { noteActivity(); return () => clearTimeout(timer.current); }, [idleMs, learner.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (overlayRoot) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); closeRef.current?.();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [overlayRoot]);

  const groups = (view.groups ?? []).filter(group => view.gems.some(row => row.group === group.id));
  const content = (
    <SchoolActivityFrame className="school-rewards-modal__frame" contentLabel="Reward totals and gems" header={<header className="school-rewards-modal__header">
      <ProfileAvatar id={learner.id} name={learner.name} size={192} />
      <div className="school-rewards-modal__heading">
        <h2 id={titleId}>{learner.name}'s rewards</h2>
        {view.week && <p className="school-rewards-modal__week">Week of {weekLabel(view.week)}</p>}
      </div>
      <SchoolButton ref={closeButtonRef} variant="plain" type="button" className="school-rewards-modal__close" aria-label="Close rewards" onClick={() => closeRef.current?.()} autoFocus={!overlayRoot}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      </SchoolButton>
    </header>} actions={onOpenBank && <SchoolButton variant="secondary" density="compact" type="button" {...pressDown(() => {
      dialogRef.current?.close();
      onOpenBank(learner.id);
    })}>Bank log <span aria-hidden="true">›</span></SchoolButton>}>
      <div className="school-rewards-modal__totals">
        <RewardTotal label="Silver" description="Silver earned this week"
          value={view.mode === 'live' && Number.isFinite(view.silver) ? coinFigure(view.silver) : null}><CoinIcon metal="silver" /></RewardTotal>
        <RewardTotal label="Gold" description="Gold in your bank"
          value={view.mode === 'live' && Number.isFinite(view.gold) ? coinFigure(view.gold) : null}><CoinIcon metal="gold" /></RewardTotal>
        <RewardTotal label="Rings" description="Rings this week"
          value={Number.isFinite(view.rings) ? view.rings.toLocaleString('en-US') : null}><RingIcon /></RewardTotal>
      </div>
      <h3 className="school-rewards-modal__section-title">Gems{view.gems.length > 0 && <span>{view.gems.length}</span>}</h3>
      <div className="school-rewards-modal__legend" aria-hidden="true">
        {groups.map(group => <span key={group.id}><AreaIcon area={group.id} />{group.label}</span>)}
      </div>
      <div className="school-rewards-modal__grid-box">
        {view.gems.length ? (
          <div className="school-rewards-modal__grid" role="list" aria-label="Your gems">
            {view.gems.map(row => (
              <div className="school-rewards-modal__gem" role="listitem" key={row.id} data-group={row.group}>
                <span role="img" aria-label={`${row.label}: ${glyphWords(row.cell)}`}><GemGlyph cell={row.cell} color={row.color} area={row.area ?? row.group} /></span>
                <span className="school-rewards-modal__gem-label" title={row.label}>{row.label}</span>
              </div>
            ))}
          </div>
        ) : <p className="school-rewards-modal__empty">{view.mode === 'off' || view.mode === 'dry-run' ? 'Rewards start soon.' : view.mode === 'unknown' ? 'Gems are unavailable.' : 'No gems to show yet.'}</p>}
      </div>
    </SchoolActivityFrame>
  );

  if (overlayRoot) {
    return (
      <SchoolDialog className="school-rewards-scrim" label={`${learner.name}'s rewards`}
        onClose={onClose} onActivity={noteActivity} initialFocusRef={closeButtonRef} dismissOnBackdrop>
        <div className="school-rewards-modal">{content}</div>
      </SchoolDialog>
    );
  }
  return createPortal(
    <AppThemeProvider pack="school" forceColorScheme="dark" style={{ minHeight: 0 }}>
      <dialog ref={dialogRef} className="school-rewards-modal" aria-labelledby={titleId} aria-modal="true"
        onCancel={event => { event.preventDefault(); closeRef.current?.(); }}
        onMouseDown={event => {
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeRef.current?.();
        }}
        onPointerDownCapture={noteActivity} onKeyDownCapture={noteActivity}>
        {content}
      </dialog>
    </AppThemeProvider>, document.body,
  );
}
