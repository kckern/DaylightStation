import { useTeacherWorkspaceApi } from '../../runtime/useSchoolFeatureApi.js';
import { SchoolDialog } from '../../portal/SchoolDialogFrame.jsx';
import { SchoolActivityFrame } from '../../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
/**
 * LogBookSheet — "this book, these kids, today" (quick-log design, 2026-10-20).
 *
 * One sheet, three steps on one screen: scan (or type) the number, see the
 * book, pick who read it and what happened. The console decides nothing the
 * server already decides: who logged it today, who is reading it now and the
 * default tracking mode come from `GET /teacher/books/:isbn/readers`, and each
 * save is one of the existing per-child verbs (`logBookPlan.js`).
 *
 * Each book is its own `BookStep`, remounted per book: its selections,
 * results, write errors and per-child retry state cannot follow the grown-up
 * to the next book. A batch still running when its book goes away stops
 * before its next child.
 *
 * The whole batch runs inside ONE `useTeacherWrite` run, so a grown-up who has
 * not picked who they are is asked once and the batch replays once. A 403
 * mid-batch ends the batch with the refusal; children already saved stay
 * saved. Any other failure is that child's alone: their face shows ✗ and a
 * Retry that resends only them.
 *
 * Retrying, per child (`progressRef`):
 * - one idempotency key per child per choice (what happened, the page, and
 *   for a new reading the tracking mode). Changing the choice after a clear
 *   refusal mints a new key: the server refuses a key replayed with different
 *   details.
 * - after an UNKNOWN outcome (no answer, a timeout, a 5xx) the request may
 *   have landed, so that child is frozen on what was first chosen: same
 *   request, same key, whatever the grown-up picks next. The server dedupes.
 * - a NEW reading is resent as the same request on the same key.
 * - an edit to an OPEN reading is re-planned from a fresh readers view, aimed
 *   at the reading the first try was aimed at: it may turn out already
 *   finished (✓, nothing sent) or changed under us (said, nothing sent).
 * - a child already ✓ is never sent again.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useBarcodeScanner } from "../../../../../../frontend/src/lib/camera/useBarcodeScanner.js";
import ProfileAvatar from "../../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";

import { useTeacherWrite } from "../useTeacherWrite.js";
import { useTeacherProfile } from "../TeacherProfileContext.jsx";
import { useBookFacts } from "../useBookFacts.js";
import { teacherLog } from "../teacherLog.js";
import { HAPPENED, failureMessage, mintLogKey, performPlan, planFor } from "./logBookPlan.js";
import BookCover from "../../books/BookCover.jsx";
import { presentBook } from "../../books/bookPresentation.js";
import { checkIsbn, hintFor } from "../../books/isbn.js";

const PANEL = 'log-book';
const WRITE_KEY = 'log-book';
const NOT_A_BOOK = 'That is not a book number. Scan the barcode with 978 or 979 under it.';
const FROZEN_NOTE = 'Retry sends what you chose first. Fix it on their shelf afterwards if needed.';
/** What a batch returns once its book has gone away: no re-ask, no replay. */
const STOPPED = Object.freeze({ ok: false, status: 0, data: { error: 'Stopped: the sheet moved on.' } });

/** How a child's last try ended, as a mark, a word for a screen reader, and whether Retry is offered. */
const RESULT = Object.freeze({
  saved: { glyph: '✓', word: 'saved', retry: false },
  failed: { glyph: '✗', word: 'didn’t save', retry: true },
  skipped: { glyph: '✗', word: 'not saved', retry: false },
  unsent: { glyph: '–', word: 'not sent', retry: true },
});

const scanLog = {
  info: (event, data) => teacherLog.read(`log-book.${event}`, data),
  warn: (event, data) => teacherLog.fetch(`log-book.${event}`, data),
};

const wholeNumber = (value) => {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return n > 0 ? n : null;
};

/**
 * The part of the grown-up's choice that one child's request is made of. A
 * mode toggle changes nothing about an edit to an open reading (it keeps its
 * own tracking), so it only counts for a child whose save opens a reading.
 */
const choiceFor = (progress, { happened, page, mode }) => [
  happened,
  happened === HAPPENED.PARTWAY ? page : '',
  progress?.aimedAt ? '' : mode,
].join('|');

const entryOf = (plan) => (plan?.kind === 'open' && plan.entry ? JSON.stringify(plan.entry) : null);

/** The server's refusal code, in either error shape the API serves. */
const refusalCode = (outcome) => outcome?.data?.code ?? outcome?.data?.error?.code ?? null;

/** No answer, a timeout or a server error: the write may have landed. */
const isUnknown = (outcome) => !outcome.ok && !outcome.skipped
  && (outcome.status === 0 || outcome.status === 408 || outcome.status >= 500);

/** Step 1: the camera, with the typed number always one tap away. */
function ScanStep({ onNumber }) {
  const videoRef = useRef(null);
  const isbnRef = useRef(null);
  const typeButtonRef = useRef(null);
  const changingInput = useRef(false);
  const setTypeButton = useCallback((button) => {
    const previous = typeButtonRef.current;
    if (!button && previous && previous === previous.ownerDocument.activeElement) {
      changingInput.current = true;
    }
    typeButtonRef.current = button;
  }, []);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [hint, setHint] = useState(null);
  const [attempt, setAttempt] = useState(0);

  const accept = (raw, via) => {
    const check = checkIsbn(String(raw ?? ''), { submit: true });
    if (check.state === 'valid') {
      teacherLog.read('log-book.number', { via, isbn: check.isbn13 });
      onNumber(check.isbn13);
      return;
    }
    teacherLog.read('log-book.not-a-book', { via });
    setHint(hintFor(check) ?? NOT_A_BOOK);
    if (via === 'camera') setAttempt((n) => n + 1); // keep scanning
  };

  const { cameraState } = useBarcodeScanner({
    active: !typing, videoRef, restartKey: attempt, logger: scanLog,
    onDecode: (raw) => accept(raw, 'camera'),
  });
  const denied = cameraState === 'denied';
  const manual = typing || denied;
  useEffect(() => {
    if (!changingInput.current) return;
    changingInput.current = false;
    (manual ? isbnRef : typeButtonRef).current?.focus();
  }, [manual]);

  const switchInput = (type) => {
    changingInput.current = true;
    setTyping(type);
    setHint(null);
  };

  const live = checkIsbn(typed);
  const final = checkIsbn(typed, { submit: true });

  return (
    <section className="teacher-logbook__scan" aria-label="Scan the book">
      {!typing && (
        <p className="teacher-logbook__note" role="status">
          {denied ? 'The camera isn’t available. Type the number under the barcode.'
            : cameraState === 'live' ? 'Hold the book barcode in view.' : 'Opening the camera…'}
        </p>
      )}
      {!manual && <>
        <SchoolButton ref={setTypeButton} variant="secondary" density="compact" type="button"
          className="teacher-logbook__manual-toggle" onClick={() => switchInput(true)}>
          Type the number
        </SchoolButton>
        <video ref={videoRef} className="teacher-logbook__video" muted playsInline aria-label="Camera" />
      </>}
      {hint && <p className="teacher-logbook__note" role="alert">{hint}</p>}
      {manual ? (
        <>
          <div className="teacher-logbook__field">
            <label htmlFor="log-book-isbn">ISBN</label>
            <input
              ref={isbnRef}
              id="log-book-isbn"
              inputMode="numeric"
              autoComplete="off"
              value={typed}
              onChange={(event) => { setTyped(event.target.value); setHint(null); }}
            />
            <SchoolButton variant="primary" type="button" disabled={final.state !== 'valid'} onClick={() => accept(typed, 'typed')}>
              Use this number
            </SchoolButton>
          </div>
          {hintFor(live) && <p className="teacher-logbook__note">{hintFor(live)}</p>}
          {!denied && (
            <SchoolButton variant="plain" type="button" className="teacher-logbook__link" onClick={() => switchInput(false)}>
              Use the camera
            </SchoolButton>
          )}
        </>
      ) : null}
    </section>
  );
}

/** Step 2: the book. A lookup never blocks a log, so a miss is still a card. */
function BookCard({ isbn, facts }) {
  if (facts.bookStatus === 'loading' || facts.bookStatus === 'idle') {
    return (
      <div className="teacher-logbook__book teacher-logbook__book--bare" aria-busy="true">
        <div><strong>ISBN {isbn}</strong><span>Looking it up…</span></div>
      </div>
    );
  }
  if (!facts.book) {
    return (
      <div className="teacher-logbook__book teacher-logbook__book--bare">
        <div>
          <strong>ISBN {isbn}</strong>
          <span>{facts.bookStatus === 'not-found'
            ? 'We couldn’t find a book with that number. You can still log it.'
            : 'That number couldn’t be looked up just now. You can still log it.'}</span>
        </div>
      </div>
    );
  }
  const shown = presentBook(facts.book);
  const pages = Number.isInteger(facts.book.pageCount) && facts.book.pageCount > 0 ? `${facts.book.pageCount} pages` : null;
  return (
    <div className="teacher-logbook__book">
      <BookCover book={facts.book} />
      <div>
        <strong>{shown.title}</strong>
        {shown.author && <span>{shown.author}</span>}
        <small>
          {pages && <>{pages} <span aria-hidden="true">·</span>{' '}</>}
          <span className="teacher-logbook__isbn">ISBN {isbn}</span>
        </small>
      </div>
    </div>
  );
}

/** Steps 2 and 3 for one book. Remounted per book (see the module note). */
function BookStep({ isbn, onAnother, onSaving, renderFrame }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const { currentTeacher, openPicker } = useTeacherProfile();
  const { run, errors } = useTeacherWrite({ panel: PANEL });
  const [reloadKey, setReloadKey] = useState(0);
  // A claim (the picker) reads the readers again.
  const facts = useBookFacts(isbn, { reloadKey: `${reloadKey}:${currentTeacher?.id ?? ''}` });
  const [selected, setSelected] = useState(() => new Set());
  const [happenedChoice, setHappened] = useState(HAPPENED.FINISHED);
  const [page, setPage] = useState('');
  const [modeChoice, setModeChoice] = useState(null);
  const [results, setResults] = useState({});
  const [saving, setSaving] = useState(false);
  // Per child: { key, choice, made, plan, aimedAt, entryDone, landedEntry,
  // frozen, rekey, done }.
  const progressRef = useRef({});
  const inFlightRef = useRef(false);
  const disposedRef = useRef(false);

  useEffect(() => {
    disposedRef.current = false;
    return () => { disposedRef.current = true; };
  }, []);
  useEffect(() => {
    onSaving?.(saving);
  }, [saving, onSaving]);
  useEffect(() => () => onSaving?.(false), [onSaving]);

  const view = facts.readers;
  const readers = view?.readers ?? [];
  const mode = modeChoice ?? view?.suggestedMode ?? 'check';
  const chosen = readers.filter((reader) => selected.has(reader.learnerId));
  // A child with a result stays listed even if deselected: a failure is
  // never hidden by a tap.
  const listed = readers.filter((reader) => selected.has(reader.learnerId) || results[reader.learnerId]);
  // Partway needs a page: a new reading in page mode, or a child already
  // reading this book by page.
  const partwayOffered = mode === 'page' || chosen.some((reader) => reader.openReading?.progressMode === 'page');
  const happened = happenedChoice === HAPPENED.PARTWAY && !partwayOffered ? HAPPENED.FINISHED : happenedChoice;
  const pageNumber = wholeNumber(page);
  const anyResult = Object.keys(results).length > 0;
  const allSaved = listed.length > 0 && listed.every((reader) => results[reader.learnerId]?.state === 'saved');

  const toggle = (learnerId) => setSelected((value) => {
    const next = new Set(value);
    if (next.has(learnerId)) next.delete(learnerId); else next.add(learnerId);
    return next;
  });

  const choice = { happened, page: pageNumber, mode };

  const batch = (learnerIds, touched) => async ({ actorId }) => {
    if (disposedRef.current) return STOPPED;
    // Read the readers again at save time: the revision count an open
    // reading's edit must carry is only as fresh as the last read of it.
    const fresh = await teacherWorkspaceApi.bookReaders(isbn, currentTeacher?.id ?? null);
    if (disposedRef.current) return STOPPED;
    if (fresh.status === 403) return fresh;
    const current = fresh.ok && Array.isArray(fresh.data?.readers) ? fresh.data : view;
    for (const learnerId of learnerIds) {
      if (disposedRef.current) return STOPPED;
      let progress = progressRef.current[learnerId];
      if (progress?.done) continue;
      if (progress?.rekey || (!progress?.frozen && (!progress || progress.choice !== choiceFor(progress, choice)))) {
        // A first try, or a new choice after a clear refusal: a new key. The
        // reading an earlier try was aimed at is kept, so a finish that
        // landed unseen is never followed by a second, duplicate reading.
        progress = {
          key: mintLogKey(), choice: null, made: choice, plan: null, aimedAt: progress?.aimedAt ?? null,
          entryDone: false, landedEntry: progress?.landedEntry ?? null, frozen: false, rekey: false, done: false,
        };
        progress.choice = choiceFor(progress, choice);
        progressRef.current[learnerId] = progress;
      }
      const made = progress.frozen ? progress.made : choice;
      // A new reading keeps its first plan: its key is bound to that request,
      // and the server dedupes the replay. Anything else is planned again on
      // the fresh view.
      if (progress.plan?.kind !== 'new') {
        const reader = current?.readers?.find((row) => row.learnerId === learnerId) ?? null;
        progress.plan = planFor(
          reader,
          { isbn, happened: made.happened, page: made.page, mode: made.mode, studyDay: current?.studyDay },
          { previousReadingId: progress.aimedAt },
        );
        if (progress.plan.kind === 'open' && !progress.aimedAt) {
          progress.aimedAt = progress.plan.readingId;
          // The signature drops the mode once the child is known to be
          // reading it: keep the one the next try will compare against.
          if (!progress.frozen) progress.choice = choiceFor(progress, made);
        }
        // An entry that already landed is not sent again, as long as it is
        // the same entry.
        progress.entryDone = progress.landedEntry !== null && entryOf(progress.plan) === progress.landedEntry;
      }
      const { plan } = progress;
      teacherLog.write('attempted', {
        panel: PANEL, learnerId, action: 'reading.quick-log', plan: plan.kind, happened: made.happened,
      });
      const outcome = await performPlan(teacherWorkspaceApi, { learnerId, progress, actorId });
      if (progress.entryDone && progress.landedEntry === null) progress.landedEntry = entryOf(plan);
      if (disposedRef.current) return STOPPED;
      if (outcome.status === 403) return outcome; // the teacher was refused: the rest are not sent
      if (outcome.ok) {
        progress.done = true;
      } else {
        const entryUnseen = plan.kind === 'open' && Boolean(plan.entry) && !progress.entryDone;
        progress.frozen = isUnknown(outcome) && (plan.kind === 'new' || entryUnseen);
        // The server says this key already carries a DIFFERENT entry (the
        // study day rolled over, say) and none of ours landed under it: the
        // same key can never go through again, so the next try mints one.
        progress.rekey = entryUnseen && progress.landedEntry === null && refusalCode(outcome) === 'IDEMPOTENCY_KEY_REUSED';
      }
      touched.add(learnerId);
      setResults((value) => ({
        ...value,
        [learnerId]: outcome.ok
          ? { state: 'saved' }
          : { state: outcome.skipped ? 'skipped' : 'failed', message: failureMessage(outcome), frozen: progress.frozen },
      }));
      teacherLog.write(outcome.ok ? 'saved' : 'refused', {
        panel: PANEL, learnerId, action: 'reading.quick-log', status: outcome.status,
        ...(outcome.alreadyDone ? { alreadyDone: true } : {}),
        ...(outcome.code ? { code: outcome.code } : {}),
        ...(progress.frozen ? { frozen: true } : {}),
      });
    }
    return { ok: true, status: 200, data: null };
  };

  const save = async (learnerIds) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSaving(true);
    const touched = new Set();
    try {
      // A run blocked on the teacher picker stays this save until its replay
      // ends (or the picker closes with nobody chosen), so a second Save, a
      // Retry or "Log another book" cannot overlap it.
      const sent = await run(WRITE_KEY, batch(learnerIds, touched), {
        awaitClaim: true,
        onSuccess: () => { if (!disposedRef.current) setReloadKey((n) => n + 1); },
      });
      // A run that ended without finishing (a 403, a picker closed with
      // nobody chosen) says so on every child it never reached.
      if (!sent && !disposedRef.current) {
        const unsent = learnerIds.filter((id) => !touched.has(id) && !progressRef.current[id]?.done);
        if (unsent.length) {
          setResults((value) => ({
            ...value,
            ...Object.fromEntries(unsent.map((id) => [id, { state: 'unsent', message: 'Not sent.' }])),
          }));
        }
      }
    } finally {
      inFlightRef.current = false;
      if (!disposedRef.current) setSaving(false);
    }
  };

  const canSave = facts.readersStatus === 'ok' && chosen.length > 0
    && (happened !== HAPPENED.PARTWAY || pageNumber !== null) && !saving;
  const faceLabel = (reader) => [
    reader.name,
    reader.today && 'logged today',
    reader.openReadingId && 'reading now',
    reader.unreadable && 'shelf unreadable',
    results[reader.learnerId] && RESULT[results[reader.learnerId].state]?.word,
  ].filter(Boolean).join(', ');

  const anotherRef = useRef(null);
  const resultRef = useRef(null);
  useEffect(() => {
    if (allSaved && !saving) {
      resultRef.current?.parentElement?.scrollTo?.({ top: 0 });
      anotherRef.current?.focus();
    }
  }, [allSaved, saving]);

  const actions = facts.readersStatus === 'ok' && (
    <>
      {!allSaved && (
        <>
          {chosen.length > 0 && (
            <p className="teacher-logbook__target">{chosen.length === 1 ? chosen[0].name : `${chosen.length} selected readers`}</p>
          )}
          <SchoolButton variant="primary" type="button" disabled={!canSave}
            onClick={() => save(chosen.map((reader) => reader.learnerId))}>Save</SchoolButton>
        </>
      )}
      {anyResult && (
        <SchoolButton ref={anotherRef} variant={allSaved ? 'primary' : 'secondary'} type="button" disabled={saving} onClick={onAnother}>Log another book</SchoolButton>
      )}
    </>
  );

  const resultSummary = anyResult && (
    <p ref={resultRef} className="teacher-logbook__summary" data-complete={allSaved} role="status" aria-label="Reading log results">
      {allSaved && 'Logged for '}
      {listed.map((reader, index) => {
        const shown = RESULT[results[reader.learnerId]?.state];
        return (
          <span key={reader.learnerId}>
            {index > 0 && ' · '}
            {reader.name}{' '}
            <span aria-hidden="true" className={allSaved ? 'teacher-visually-hidden' : undefined}>{shown?.glyph ?? '…'}</span>
            <span className="teacher-visually-hidden">{` ${shown?.word ?? 'saving'}`}</span>
          </span>
        );
      })}
    </p>
  );

  return renderFrame(
    <>
      <BookCard isbn={isbn} facts={facts} />
      {allSaved && resultSummary}
      {!anyResult && (
        <SchoolButton variant="plain" type="button" className="teacher-logbook__link" disabled={saving} onClick={onAnother}>Scan a different book</SchoolButton>
      )}

      {facts.readersStatus === 'loading' && <p className="teacher-logbook__note">Checking who has this book…</p>}
      {facts.readersStatus === 'refused' && (currentTeacher ? (
        <p className="teacher-logbook__note">{currentTeacher.name} can’t log books here.</p>
      ) : (
        <div className="teacher-logbook__actions">
          <p className="teacher-logbook__note">Choose who is logging to see this book’s readers.</p>
          <SchoolButton variant="plain" type="button" onClick={openPicker}>Choose teacher</SchoolButton>
        </div>
      ))}
      {facts.readersStatus === 'error' && (
        <div className="teacher-logbook__actions">
          <p className="teacher-logbook__note">Couldn’t check who has this book.</p>
          <SchoolButton variant="plain" type="button" onClick={() => setReloadKey((n) => n + 1)}>Try again</SchoolButton>
        </div>
      )}

      {facts.readersStatus === 'ok' && (
        <>
          <h3 className="teacher-logbook__section-title">{allSaved ? 'Add another reader' : 'Who read it?'}</h3>
          <div className="teacher-logbook__faces" role="group" aria-label="Who read it">
            {readers.map((reader) => {
              const result = results[reader.learnerId];
              const shown = result ? RESULT[result.state] : null;
              const pressed = selected.has(reader.learnerId);
              return (
                <div key={reader.learnerId} className="teacher-logbook__face-wrap">
                  <SchoolButton variant="plain"
                    type="button"
                    className="teacher-logbook__face"
                    aria-pressed={pressed}
                    aria-label={faceLabel(reader)}
                    disabled={Boolean(reader.unreadable) || result?.state === 'saved'}
                    onClick={() => toggle(reader.learnerId)}
                  >
                    <span aria-hidden="true"><ProfileAvatar id={reader.learnerId} name={reader.name} /></span>
                    <span className="teacher-logbook__face-name">{reader.name}</span>
                    {reader.today && <b className="teacher-logbook__badge">Logged today</b>}
                    {reader.openReadingId && <b className="teacher-logbook__badge teacher-logbook__badge--open">Reading now</b>}
                    {reader.unreadable && <b className="teacher-logbook__badge teacher-logbook__badge--warn">Shelf unreadable</b>}
                    {(shown || pressed) && <i aria-hidden="true">{shown?.glyph ?? '✓'}</i>}
                  </SchoolButton>
                  {pressed && reader.today && !result && (
                    <p className="teacher-logbook__note">Already logged today. Saving logs it again.</p>
                  )}
                  {result?.state === 'skipped' && <p className="teacher-logbook__note">{result.message}</p>}
                  {shown?.retry && (
                    <>
                      <p className="teacher-panel__error">{result.message}</p>
                      {result.frozen && <p className="teacher-logbook__note">{FROZEN_NOTE}</p>}
                      <SchoolButton variant="plain"
                        type="button"
                        className="teacher-logbook__retry"
                        aria-label={`Retry ${reader.name}`}
                        disabled={saving}
                        onClick={() => save([reader.learnerId])}
                      >
                        Retry
                      </SchoolButton>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {!allSaved && (
            <>
              <h3 className="teacher-logbook__section-title">What happened?</h3>
              <div className="teacher-logbook__happened" role="group" aria-label="What happened">
                <SchoolButton variant="plain" type="button" aria-pressed={happened === HAPPENED.FINISHED} onClick={() => setHappened(HAPPENED.FINISHED)}>Finished today</SchoolButton>
                <SchoolButton variant="plain" type="button" aria-pressed={happened === HAPPENED.STARTED} onClick={() => setHappened(HAPPENED.STARTED)}>Started today</SchoolButton>
                {partwayOffered && (
                  <SchoolButton variant="plain" type="button" aria-pressed={happened === HAPPENED.PARTWAY} onClick={() => setHappened(HAPPENED.PARTWAY)}>Partway</SchoolButton>
                )}
              </div>
              {happened === HAPPENED.PARTWAY && (
                <div className="teacher-logbook__field">
                  <label htmlFor="log-book-page">Page they are on</label>
                  <input id="log-book-page" inputMode="numeric" value={page} onChange={(event) => setPage(event.target.value)} />
                </div>
              )}
              <div className="teacher-logbook__mode" role="group" aria-label="Tracking">
                <span>Tracking:</span>
                <SchoolButton variant="plain" type="button" aria-pressed={mode === 'check'} onClick={() => setModeChoice('check')}>Check-ins</SchoolButton>
                <SchoolButton variant="plain" type="button" aria-pressed={mode === 'page'} onClick={() => setModeChoice('page')}>Pages</SchoolButton>
              </div>
              {chosen.some((reader) => reader.openReadingId) && (
                <p className="teacher-logbook__note">A book someone is reading now keeps its own tracking.</p>
              )}
            </>
          )}

          {errors[WRITE_KEY] && <p className="teacher-panel__error">{errors[WRITE_KEY]}</p>}
          {!allSaved && resultSummary}
        </>
      )}
    </>, actions
  );
}

export default function LogBookSheet({ open, onClose, returnFocusRef = null }) {
  const { pickerOpen, currentTeacher } = useTeacherProfile();
  const [isbn, setIsbn] = useState(null);
  const [generation, setGeneration] = useState(0);
  const [saving, setSaving] = useState(false);
  const savingId = useId();
  const showSaving = saving && currentTeacher && !pickerOpen;
  const closeRef = useRef(null);
  const headingRef = useRef(null);
  const stepRef = useRef(null);
  const pickerWasOpenRef = useRef(false);

  const reset = () => {
    setIsbn(null);
    setGeneration((n) => n + 1);
  };
  useEffect(() => { if (!open) reset(); }, [open]);

  // A step change unmounts whatever held focus (the ISBN field, a face):
  // put it on the heading rather than leaving it on the page.
  const step = open ? `${generation}:${isbn ?? ''}` : null;
  useEffect(() => {
    const previous = stepRef.current;
    stepRef.current = step;
    if (step && previous && previous !== step) headingRef.current?.focus();
  }, [step]);

  // The teacher picker sits above the sheet and takes focus; when it closes,
  // focus comes back into the sheet if it landed outside.
  useEffect(() => {
    const closed = pickerWasOpenRef.current && !pickerOpen;
    pickerWasOpenRef.current = Boolean(pickerOpen);
    if (open && closed) {
      const dialog = headingRef.current?.closest('[role="dialog"]');
      if (!dialog?.contains(document.activeElement) || document.activeElement === dialog) headingRef.current?.focus();
    }
  }, [open, pickerOpen]);

  if (!open) return null;

  const close = () => {
    if (saving) return; // a running batch finishes, or stops, before the sheet goes
    reset();
    onClose?.();
  };
  const renderFrame = (content, actions) => (
    <SchoolActivityFrame className="school-dialog-frame__panel teacher-logbook__card" actions={actions}
      feedback={showSaving ? <span id={savingId}>Saving reading activity…</span> : undefined} header={
      <header className="school-activity__header teacher-logbook__head">
        <h2 className="school-activity__title" ref={headingRef} tabIndex={-1}>Log a book</h2>
        <SchoolButton variant="secondary" density="compact" type="button" ref={closeRef} disabled={saving} onClick={close}>Close</SchoolButton>
      </header>
    }>{content}</SchoolActivityFrame>
  );

  return (
    <SchoolDialog className="teacher-logbook" label="Log a book" onClose={close}
      returnFocusRef={returnFocusRef} initialFocusRef={closeRef} closeDisabled={saving} active={!pickerOpen}
      describedBy={showSaving ? savingId : undefined}>
      {isbn
        ? <BookStep key={generation} isbn={isbn} onAnother={reset} onSaving={setSaving} renderFrame={renderFrame} />
        : renderFrame(<ScanStep key={generation} onNumber={setIsbn} />)}
    </SchoolDialog>
  );
}
