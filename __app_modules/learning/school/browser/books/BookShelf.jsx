import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/** Learner reading workspace: bounded collections, focused editors, and inline save results. */
import { useCallback, useEffect, useRef } from 'react';
import { useBookShelf } from "./useBookShelf.js";
import BookHistory from "./BookHistory.jsx";
import ReadingPips, { MAX_PIPS } from "../reading/ReadingPips.jsx";
import UpdateBook from "./UpdateBook.jsx";
import AddBook from "./AddBook.jsx";
import SaveReceipt from "./SaveReceipt.jsx";
import CompletedBook from "./CompletedBook.jsx";
import { recentOutcomes } from "./readingHistory.js";
import Icon from "../home/icons/Icon.jsx";
import ProfileAvatar from "../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import ScreenHeader from "../shared/ScreenHeader.jsx";
import ScanStatusChip from "./ScanStatusChip.jsx";
import { schoolLog } from "../schoolLog.js";

/**
 * The window word after the launcher's label (design §3): the label carries
 * no window, and a weekly target would otherwise read like a daily one.
 */
const WINDOW_WORD = { day: ' today', week: ' this week', month: ' this month' };

export function obligationSentence(obligation) {
  if (!obligation) return null;
  const label = typeof obligation.label === 'string' ? obligation.label.trim() : '';
  if (!label) return null;
  return `${label}${WINDOW_WORD[obligation.per] ?? ''}`;
}

const ON_SHELF = new Set(['reading', 'unread']);

/**
 * The panel's local date as a `YYYY-MM-DD` key — the FALLBACK for `today`
 * when the shelf read carried no `studyDay`. Not the study day: see above.
 */
export function localDayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function LearnerChip({ learner }) {
  if (!learner) return null;
  const name = learner.name || learner.id || 'Student';
  // A learner id is the household user id, so the portrait lives at the same
  // place LaunchCard reads it from; an avatar override wins when one is set.
  const avatarId = learner.avatar?.kind === 'learner' ? learner.avatar.id : learner.id;
  return (
    <div className="school-selfservice-card__learner">
      <ProfileAvatar id={avatarId} name={name} size={48} />
      <span>{name}</span>
    </div>
  );
}

/**
 * Adding a book is a BOOK on the shelf, not a control beside it.
 *
 * It used to be a button in the row's heading wearing the error-retry class,
 * which put the one thing a child comes to this screen to do in the corner and
 * in the costume of a recovery action. Now it takes a book's own footprint —
 * the same 2:3 slot every cover letterboxes into, drawn empty with a plus —
 * and stands in the row beside whatever is already being read. An empty shelf
 * is then a shelf with one empty book on it, which is an invitation; the
 * sentence it replaced ("Ready for your next book") was only an observation.
 */
function AddTile({ first, onSelect, disabled = false, manualEntry = true }) {
  return (
    // A POSTER FRAME AND NOTHING AROUND IT: the dashed slot a cover would fill,
    // a plus in it, the words under it. It used to be that slot inside a
    // dashed card — a box in a box — which read as chrome rather than as the
    // empty place on the shelf where the next book goes.
    <SchoolButton variant="plain"
      type="button"
      className="school-books-tile school-books-tile--add"
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="school-books-tile__art">
        <span className="school-books-tile__cover school-books-tile__slot" aria-hidden="true">
          <Icon name="plus" className="school-books-tile__plus" />
        </span>
      </span>
      <span className="school-books-tile__text">
        <span className="school-books-tile__title">{first ? 'Add your first book' : 'Add a book'}</span>
        <span className="school-books-tile__caption">{manualEntry ? 'Tap to type the number' : 'Scan the barcode'}</span>
      </span>
    </SchoolButton>
  );
}

function Fault({ error, onRetry, needsRefresh = false, busy = false }) {
  if (!error?.message) return null;
  return (
    <div className="school-books__fault" role="alert">
      <p className="school-books__fault-text">{error.message}</p>
      <SchoolButton variant="plain" type="button" className="school-books__retry" disabled={busy} onClick={onRetry}>{needsRefresh ? 'Retry shelf' : 'Try again'}</SchoolButton>
    </div>
  );
}

function Shelf({ shelf, error, actions, receipt, busy, needsRefresh, today, manualEntry = true }) {
  const items = (shelf?.items ?? []).filter((item) => ON_SHELF.has(item?.projection?.status ?? 'reading'));
  // Finished AND set aside: one row for everything the child is done with, the
  // tile's own mark saying which is which.
  const done = recentOutcomes(shelf?.items);
  const awaitingShelf = busy || needsRefresh;
  const obligation = shelf?.obligation ?? null;
  const sentence = obligationSentence(obligation);
  const incompatible = new Set(obligation?.incompatibleBooks ?? []);
  return (
    <>
      <Fault error={error} onRetry={actions.retry} needsRefresh={needsRefresh} busy={busy} />
      {receipt && <SaveReceipt receipt={receipt} busy={busy} inline onUndo={actions.undoFinish} />}
      <div className="school-books__collections">
        {/* The obligation stands alone now that the grid has no section
            headings to hang it from — the same pips, still the shelf's own
            actual/target, just no longer introducing a "Today" row that no
            longer exists. */}
        {obligation && (
          <div className="school-books__shelf-heading">
            {Number.isFinite(obligation.target) && obligation.target >= 1 && obligation.target <= MAX_PIPS && sentence && (
              <p className="school-books__goal" aria-hidden="true">{sentence}</p>
            )}
            <ReadingPips
              count={Number.isFinite(obligation.actual) ? obligation.actual : 0}
              target={Number.isFinite(obligation.target) ? obligation.target : null}
              label={sentence}
              className="school-books__pips"
              testId="shelf-obligation"
            />
          </div>
        )}
        {/* ONE GRID: the Add tile, then what is being read, then every day
            back to the beginning. Today and history used to be two sections
            with their own headings and their own scroll behaviour; a child
            reading the shelf had to cross a seam to see yesterday. */}
        <BookHistory
          lead={<AddTile first={(shelf?.items ?? []).length === 0} disabled={awaitingShelf} onSelect={actions.startAdd} manualEntry={manualEntry} />}
          reading={items}
          items={done}
          today={today}
          onSelect={awaitingShelf ? null : actions.openItem}
          incompatibleMetricFor={(item) => (incompatible.has(item.bookId) ? obligation.metric : null)}
        />
      </div>
    </>
  );
}

/**
 * @param {object} props
 * @param {string} props.learnerId
 * @param {string} props.grant - the `bookGrant` the mount effect carried.
 * @param {number} [props.idleTimeoutSeconds]
 * @param {(reason: 'done'|'idle') => void} [props.onExit]
 * @param {(ready: boolean) => void} [props.onScanReadyChange] - whether this
 *   shelf is ASKING for a barcode right now (its shelf view, the add flow's
 *   barcode step, a finished book's "scan its barcode"). SchoolApp claims an
 *   incoming scan for this child only then; mid-entry a scan must not remount
 *   the shelf and throw the child's half-entered book away.
 */
/**
 * What the scan chip says, from what SchoolApp knows (`scanStatus`) and what
 * the shelf holds. `scanStatus.acknowledging` is the scan this shelf is about
 * to claim (`useBookScanEntry`); `scanStatus.cards` are the pile's unfiled
 * cards scanned since the shelf opened (`BookPile`). A card is waiting unless
 * it is the scan being acknowledged or one already handed to this shelf;
 * handed scans not yet on screen (`queuedScans`) wait too.
 */
export function scanChipState(scanStatus, { queuedScans = 0, wasHanded = () => false } = {}) {
  const acknowledging = scanStatus?.acknowledging ?? null;
  const cards = (scanStatus?.cards ?? []).filter((card) => card.intentId !== acknowledging?.intentId && !wasHanded(card.intentId));
  return {
    acknowledging,
    waiting: cards.length + queuedScans,
    waitingIntents: cards.map((card) => card.intentId).filter(Boolean),
    superseded: cards.filter((card) => card.superseded).map((card) => ({ id: card.id, label: card.label ?? card.isbn13 })),
  };
}

export default function BookShelf({ learnerId, grant, idleTimeoutSeconds, onExit, initialBookEntry, openAdd = false, onScanReadyChange = null, scanStatus = null }) {
  // Intents the chip already counted as waiting. Their "Got it" when the
  // shelf finally claims them is not an acknowledgement — the child was told
  // long before — and logging it would put a whole step's wait into the
  // acknowledgement latency. Their `scan.visible` is logged `queued`.
  const seenWaiting = useRef(new Set());
  const wasWaiting = useCallback((intentId) => seenWaiting.current.has(intentId), []);
  const { view, step, shelf, studyDay, earliestFinishDay, manualEntry, scannedBookId, learner, error, busy, needsRefresh = false, receiptHeld = false, queuedScans = 0, wasHanded, current, receipt, add, actions } = useBookShelf({ learnerId, grant, idleTimeoutSeconds, onExit, initialBookEntry, openAdd, wasWaiting });
  const chip = scanChipState(scanStatus, { queuedScans, wasHanded });
  // Not while a fresh save receipt is held: a scan claimed then could only be
  // queued, and a close inside the hold dropped a book the server had already
  // handed over. Left pending, it is claimed when the hold lifts, or stays in
  // the pile if the shelf closes first.
  const scanReady = !busy && !needsRefresh && !receiptHeld
    && (view === 'shelf' || view === 'completed' || (view === 'add' && step === 'number'));
  // Once per scan, on the render that first says "Got it". `receivedAt` is
  // the server's clock and `Date.now()` the panel's: the figure carries any
  // skew between the two.
  const ackId = chip.acknowledging?.intentId ?? null;
  const ackRef = useRef(chip.acknowledging);
  ackRef.current = chip.acknowledging;
  const ackLogged = useRef(null);
  // Only while the shelf is NOT asking for a barcode: on a scan-ready shelf
  // the pile read can beat the pending read by one round trip, and that
  // card is not waiting — it is the scan about to be acknowledged.
  useEffect(() => {
    if (scanReady) return;
    for (const intentId of chip.waitingIntents) {
      seenWaiting.current.add(intentId);
      if (seenWaiting.current.size > 64) seenWaiting.current.delete(seenWaiting.current.values().next().value);
    }
  });
  useEffect(() => {
    if (!ackId || ackLogged.current === ackId) return;
    ackLogged.current = ackId;
    if (seenWaiting.current.has(ackId)) return;
    const received = Date.parse(ackRef.current?.receivedAt ?? '');
    schoolLog.bookShelf('scan.acknowledged', { screenId: ackRef.current?.screenId ?? null, msSinceReceived: Number.isFinite(received) ? Math.max(0, Date.now() - received) : null });
  }, [ackId]);
  const reportRef = useRef(onScanReadyChange);
  reportRef.current = onScanReadyChange;
  useEffect(() => { reportRef.current?.(scanReady); }, [scanReady]);
  useEffect(() => () => reportRef.current?.(false), []);

  if (view === 'closed') return null;
  // The server's study day, re-read on every shelf fetch; the DayPickers are
  // keyed on it, so a rollover reaching the next read remounts them with a
  // fresh default. The local date is only for a server that said nothing.
  const today = studyDay ?? localDayKey();

  let body;
  if (view === 'loading') {
    body = error
      ? <Fault error={error} onRetry={actions.retry} />
      : <p className="school-books__loading">Getting your shelf…</p>;
  } else if (view === 'completed' && current) {
    body = <CompletedBook item={current} actions={actions} canReadAgain={manualEntry !== false || current.bookId === scannedBookId} />;
  } else if (view === 'update' && current) {
    body = <UpdateBook key={current.itemId} item={current} today={today} earliestDay={earliestFinishDay} error={error} busy={busy} actions={actions} />;
  } else if (view === 'add') {
    body = <AddBook key={add.entryId ?? 'isbn'} step={step} add={add} today={today} earliestDay={earliestFinishDay} error={error} busy={busy} actions={actions} manualEntry={manualEntry} />;
  } else {
    body = <Shelf shelf={shelf} error={error} actions={actions} receipt={receipt} busy={busy} needsRefresh={needsRefresh} today={today} manualEntry={manualEntry} />;
  }

  return (
    <div className="school-books" data-testid="book-shelf" onClickCapture={actions.noteActivity} onPointerDownCapture={actions.noteActivity} onInputCapture={actions.noteActivity}>
      <SchoolActivityFrame
        className="school-books__workspace"
        header={
          <ScreenHeader
            className="school-books__header"
            title="Reading"
            identity={<LearnerChip learner={learner} />}
            onBack={['completed', 'update', 'add'].includes(view) ? actions.back : null}
            backDisabled={busy}
            onDone={actions.done}
            status={<ScanStatusChip acknowledging={Boolean(chip.acknowledging)} waiting={chip.waiting} superseded={chip.superseded} />}
          />
        }
      >
        <div className="school-books__body">{body}</div>
      </SchoolActivityFrame>
    </div>
  );
}
