import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * BookPile — the Portal screen for scanning a stack of books and filing them.
 *
 * ONE SESSION, ONE CHILD. Scans stack up as cards; one face tap files every
 * unfiled card to that child, and later scans in the session file to them by
 * themselves (`useBookPile`). Nothing here asks "who?" per book. Giving one
 * book to someone else, or removing a mis-scan, sits behind a card's Change
 * button on purpose: splitting a pile is the exception, not the flow.
 * (Design: ops:docs/superpowers/specs/2026-10-30-portal-book-pile-design.md.)
 *
 * FULL SCREEN ONLY WHILE SOMEONE IS SCANNING. The screen takes the panel while
 * the session is live (filed cards stay on it so a wrong reader can still be
 * fixed) unless set aside with Later. Otherwise unfiled books wait in a corner
 * card — the keypad must never be held hostage by a pile nobody finished, and
 * the cards themselves are kept until the study day ends. A pile of nothing
 * but unreadable barcodes raises no card at all. While the panel is busy the
 * corner card is the only form, and only before a reader is picked: a picked
 * reader files silently.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolDialogFrame, wrapSchoolDialogTab } from '../portal/SchoolDialogFrame.jsx';
import { useSchoolSurface } from '../portal/SchoolSurface.jsx';
import { useSchoolCommands } from '../portal/useSchoolCommands.js';
import useArmedAction from "../../../../../frontend/src/lib/identity/useArmedAction.js";
import BookCover from "./BookCover.jsx";
import Icon from "../home/icons/Icon.jsx";
import LearnerChoice from "./LearnerChoice.jsx";
import { presentBook } from "./bookPresentation.js";
import { useBookPile } from "./useBookPile.js";
import { schoolLog } from "../schoolLog.js";

// A card a face tap can still do something for: fileable now, or still being
// looked up (the tap makes its child the reader, who gets it when it lands).
const AWAITING_A_FACE = new Set(['ready', 'not-found', 'loading']);

function chipFor(card, nameOf) {
  if (card.status === 'loading') return { text: 'Looking up…', tone: 'muted' };
  if (card.error) return { text: card.error, tone: 'danger' };
  if (card.state === 'filing') return { text: 'Filing…', tone: 'muted' };
  if (card.state === 'filed' && card.outcome === 'already-today') return { text: `${nameOf(card.learnerId)} already has it today`, tone: 'note' };
  if (card.state === 'filed') return { text: nameOf(card.learnerId), tone: 'done' };
  if (card.state === 'claimed') return { text: 'Opened on a shelf', tone: 'muted' };
  if (card.status === 'not-found') return { text: 'Not in the catalog — files by number', tone: 'muted' };
  return null;
}

function CornerOffer({ count, confirmExit, onOpen, safe }) {
  const [minimized, setMinimized] = useState(false);
  const { armed, trigger, reset } = useArmedAction(onOpen, { armMs: 4000 });
  return (
    <aside className="school-book-scan__notice" data-minimized={minimized} data-quiz={confirmExit} data-testid="book-pile-offer">
      {minimized ? (
        <SchoolButton variant="secondary" density="compact" type="button" onClick={() => setMinimized(false)}>
          Scanned books ({count})
        </SchoolButton>
      ) : (
        <div className="school-book-scan__notice-body">
          <p className="school-book-scan__notice-title" role="status">{count === 1 ? '1 book scanned — open when ready' : `${count} books scanned — open when ready`}</p>
          {armed && <p className="school-book-scan__notice-warn">Leave the quiz? Your answers so far won&rsquo;t be saved.</p>}
          <div className="school-book-scan__notice-actions">
            <SchoolButton variant="secondary" density="compact" type="button" onClick={() => (confirmExit ? trigger() : onOpen())}>
              {armed ? 'Leave quiz and open books' : 'Open it'}
            </SchoolButton>
            {!safe && <SchoolButton variant="plain" density="compact" type="button" onClick={() => { reset(); setMinimized(true); }}>
              {confirmExit ? 'Keep taking quiz' : 'Keep working'}
            </SchoolButton>}
          </div>
        </div>
      )}
    </aside>
  );
}

function ChangeSheet({ card, title, roster, busy, onMove, onRemove, onClose }) {
  const [choosing, setChoosing] = useState(false);
  const others = roster.filter((learner) => learner.id !== card.learnerId);
  return (
    <SchoolDialogFrame className="school-learner-door" title={title} label={`Change ${title}`}
      closeLabel="Cancel" onClose={onClose}>
      <div className="school-book-pile__sheet-actions">
        {others.length > 0 && (
          <SchoolButton variant="secondary" density="compact" type="button" disabled={busy}
            aria-expanded={choosing} onClick={() => setChoosing(value => !value)}>
            Give to someone else
          </SchoolButton>
        )}
        <SchoolButton variant="plain" density="compact" type="button" disabled={busy}
          onClick={() => { onRemove(card.id); onClose(); }}>Remove</SchoolButton>
      </div>
      {choosing && (
        <>
          <h3 className="school-learner-door__prompt">Who read this one?</h3>
          <LearnerChoice roster={others} busy={busy} onChoose={learnerId => { onMove(card.id, learnerId); onClose(); }} />
        </>
      )}
    </SchoolDialogFrame>
  );
}

/**
 * The cards an open shelf should count as waiting for it: unfiled, scanned
 * after the shelf opened (`before` — the unfiled card ids at that moment),
 * and openable (not an unreadable barcode or a failed lookup). Each carries
 * its intent, so the shelf can tell the scan it is acknowledging or already
 * holds from one still behind it, and whether the server superseded it.
 */
export function shelfWaitingCards(cards, before) {
  return cards
    .filter((card) => card.state === 'unfiled' && !before.has(card.id) && card.status !== 'invalid' && card.status !== 'unavailable')
    .map((card) => ({ id: card.id, intentId: card.intentId ?? null, isbn13: card.isbn13,
      label: card.book?.title ? presentBook(card.book).title : card.isbn13, superseded: Boolean(card.superseded) }));
}

export default function BookPile({ screenId, roster = [], safe, onOpen = null, confirmExit = false, scopeLearnerId = null, onShelfCards = null }) {
  const { overlayRoot } = useSchoolSurface();
  const doneButton = useRef(null);
  const queue = useRef(null);
  const { cards, reader, live, lastScanAt, unfiled, busy, error, lastFiled = null, file, move, remove, enabled, loaded = true } = useBookPile({ screenId, scopeLearnerId });
  // AN OPEN SHELF COUNTS WHAT WAITS FOR IT (book-scan experience task 3). The
  // pile stands aside while a shelf is open, but its cards are the only place
  // a scan that landed mid-step — or one the server superseded — is visible.
  // Cards already unfiled when the shelf opened are the pile's, not the shelf's.
  const openedWith = useRef(null);
  const shelfReportRef = useRef(onShelfCards);
  shelfReportRef.current = onShelfCards;
  const shelfReported = useRef(undefined);
  useEffect(() => {
    let next = null;
    if (scopeLearnerId) {
      if (openedWith.current?.scope !== scopeLearnerId) {
        if (!loaded) return;
        openedWith.current = { scope: scopeLearnerId, before: new Set(unfiled.map((card) => card.id)) };
      }
      next = shelfWaitingCards(cards, openedWith.current.before);
    } else {
      openedWith.current = null;
    }
    const key = JSON.stringify(next);
    if (shelfReported.current === key || (shelfReported.current === undefined && next === null)) { shelfReported.current = key; return; }
    shelfReported.current = key;
    shelfReportRef.current?.(next);
  }, [scopeLearnerId, cards, unfiled, loaded]);
  const [changing, setChanging] = useState(null);
  // Later sets the screen aside until the next scan; Open brings it back.
  const [laterAt, setLaterAt] = useState(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (!live && !unfiled.length) setExpanded(false); }, [live, unfiled.length]);
  const names = useMemo(() => new Map(roster.map((learner) => [learner.id, learner.name || learner.id])), [roster]);
  const nameOf = (id) => names.get(id) ?? id ?? '';

  // Which form the pile takes. Computed before any early return so the
  // transition can be logged once (`book-pile.shown`), whichever it is.
  const waiting = unfiled.filter((card) => card.status !== 'invalid').length;
  const setAside = laterAt !== null && laterAt === lastScanAt;
  const full = safe && cards.length > 0 && ((live && !setAside) || expanded);
  // An open shelf owns its scans; the pile has nothing to say there.
  const mode = !enabled || scopeLearnerId ? 'hidden'
    : full ? 'full'
      : (waiting === 0 || (!safe && (reader || !onOpen))) ? 'hidden' : 'corner';
  const shownMode = useRef('hidden');
  useEffect(() => {
    if (shownMode.current === mode) return;
    shownMode.current = mode;
    schoolLog.bookShelf('book-pile.shown', { screenId, mode, cards: cards.length, waiting, live, reader: reader ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per transition, with the counts at that moment
  }, [mode]);

  const setAsidePile = () => { setLaterAt(lastScanAt); setExpanded(false); };
  useSchoolCommands({ escape: setAsidePile, '*': event => wrapSchoolDialogTab(event, queue.current) },
    { enabled: mode === 'full', priority: 90, preserveNativeActivation: true });
  useLayoutEffect(() => {
    if (mode !== 'full') return undefined;
    const trigger = document.activeElement;
    doneButton.current?.focus();
    return () => { if (trigger?.isConnected) trigger.focus(); };
  }, [mode, overlayRoot]);

  if (mode === 'hidden') return null;
  if (!full) {
    const open = () => { setLaterAt(null); setExpanded(true); if (!safe) onOpen(); };
    return <CornerOffer key={lastScanAt} count={waiting} safe={safe} confirmExit={!safe && confirmExit} onOpen={open} />;
  }

  const readyToFile = unfiled.filter(card => AWAITING_A_FACE.has(card.status) && !card.error).length;
  const title = readyToFile ? `Books to file · ${readyToFile}` : reader ? `Filing to ${nameOf(reader)}` : 'Review scanned books';
  const hint = readyToFile ? 'Scan more books anytime.'
    : reader ? `New scans go to ${nameOf(reader)}.` : 'Check the scan details below.';
  const editing = changing ? cards.find(card => card.id === changing) : null;
  const queueCards = [...unfiled, ...cards.filter(card => card.state !== 'unfiled')];
  const confirmation = lastFiled?.count > 0
    ? `Filed ${lastFiled.count === 1 ? '1 book' : `${lastFiled.count} books`} to ${nameOf(lastFiled.learnerId)}`
    : null;

  const view = (
    <section ref={queue} tabIndex={-1} className="school-book-pile" data-scoped={Boolean(overlayRoot)} data-ime="off" aria-label="Books to file">
      <SchoolActivityFrame className="school-book-pile__frame" header={
        <header className="school-activity__header">
          <div className="school-book-pile__heading">
            <h2 className="school-activity__title">{title}</h2>
            <p className="school-book-pile__hint">{hint}</p>
          </div>
          <SchoolButton ref={doneButton} variant="secondary" density="compact" type="button" onClick={setAsidePile}>
            {readyToFile ? 'Later' : 'Done'}
          </SchoolButton>
        </header>
      } feedback={busy ? 'Saving changes…' : confirmation && (
        <div className="school-book-pile__filed">
          <Icon name="book-finished" className="school-book-pile__filed-mark" />
          <span>{confirmation}</span>
        </div>
      )} actions={readyToFile > 0 && (
        <div className="school-book-pile__faces">
          <p className="school-book-pile__label">File these books to</p>
          <LearnerChoice roster={roster} busy={busy} onChoose={file} />
        </div>
      )}>
        {error && <p className="school-learner-door__error" role="alert">{error}</p>}
        <ul className="school-book-pile__cards" aria-label="Scanned books">
          {queueCards.map(card => {
            const book = presentBook({ isbn13: card.isbn13, ...card.book });
            const label = card.book?.title ? book.title : card.isbn13;
            const chip = chipFor(card, nameOf);
            return (
              <li key={card.id} className="school-book-pile__card">
                <BookCover book={card.book ?? { isbn13: card.isbn13 }} className="school-book-pile__cover" loading="lazy" />
                <div className="school-book-pile__card-info">
                  <span className="school-book-pile__title">{label}</span>
                  {chip && <span className={`school-book-pile__chip school-book-pile__chip--${chip.tone}`}>{chip.text}</span>}
                  {card.duplicates > 0 && <span className="school-book-pile__chip school-book-pile__chip--note">Scanned twice</span>}
                </div>
                {(card.state === 'unfiled' || card.state === 'filed') && (
                  <SchoolButton variant="plain" density="compact" type="button" className="school-book-pile__change"
                    aria-label={`Change ${label}`} onClick={() => setChanging(card.id)}>
                    Change
                  </SchoolButton>
                )}
              </li>
            );
          })}
        </ul>
      </SchoolActivityFrame>
      {editing && (
        <ChangeSheet card={editing} title={editing.book?.title ? presentBook(editing.book).title : editing.isbn13}
          roster={roster} busy={busy} onMove={move} onRemove={remove} onClose={() => setChanging(null)} />
      )}
    </section>
  );
  return overlayRoot ? createPortal(view, overlayRoot) : view;
}
