import { useCardLadderAdminApi } from '../../runtime/useSchoolFeatureApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { SchoolSelect } from '../../portal/SchoolSelect.jsx';
/**
 * CardLadderWordsPanel — a grown-up's word-by-word controls for one word-
 * ladder deck (task-5-brief.md; `__docs/reference/school/card-ladder.md`
 * "Grown-up word controls"). One panel per enrollment: `WordsView` renders
 * one of these per card-ladder deck the learner is enrolled in.
 *
 * Reads `GET /card-ladder/admin/words` — every word the learner can meet in
 * this package, its ladder state, and its judged typed (3.3) answers from the
 * last 14 study days, newest first. Every write here re-reads the deck
 * afterward rather than guessing what the write changed, the same contract
 * `ReadingShelfPanel` uses.
 *
 * Below the words, a **Tuning** section (`GET /card-ladder/admin/tuning`):
 * the tuning agent's current values vs defaults, its last status and notes,
 * and its history with Undo per applied change (card-ladder.md "Tuning").
 *
 * `cardLadderAdminApi`, not `teacherWorkspaceApi` or `schoolApi`: the admin
 * routes are mounted at `/api/v1/school/card-ladder/admin`, a sibling base
 * neither existing client owns.
 */
import { useEffect, useState } from 'react';
import { usePanelFetch } from "../usePanelFetch.js";
import { useTeacherWrite } from "../useTeacherWrite.js";
import { useTeacherProfileOptional } from "../TeacherProfileContext.jsx";
import { teacherLog } from "../teacherLog.js";
import PanelFrame from "./PanelFrame.jsx";

import { humanDate } from "../teacherDates.js";
import { labelize } from "../labelize.js";
import { isCardLadderPolicy } from "../../Programs/Flashcards/CardLadder/cardLadderMode.js";

const PANEL = 'card-ladder-words';
const TUNING_LABEL = { 'batch.newPerDay': 'New words per day', 'round.size': 'Words per round' };

/** `markMastered`'s stage argument: `GAPS[min(n,5)]` bounds it at 5. */
const STAGES = [0, 1, 2, 3, 4, 5];

const STATE_LABEL = {
  new: 'New', introduced: 'Introduced', learning: 'Learning', recognised: 'Recognized', mastered: 'Mastered', tricky: 'Tricky',
};

function StateChip({ word, cards }) {
  let value = word.level ?? word.state ?? 'new';
  if (value === 'mastered' || value === 'recognised') value = word.typedSignedOff ? 'mastered' : 'recognised';
  const label = value === 'mastered' && cards === 'standard' ? 'Typed independently' : STATE_LABEL[value] ?? value;
  return <span className={`teacher-card-ladder__chip teacher-card-ladder__chip--${value}`}>{label}</span>;
}

/**
 * One judged typed answer. Score and reason stay hidden until a grown-up
 * expands the row — the table would otherwise read as a wall of grading
 * detail nobody asked to see yet — and Re-grade lives inside that fold so the
 * scannable row never carries a destructive control under a browsing thumb.
 */
function TypedAnswer({ term, answer, onRegrade, busy, error }) {
  const [open, setOpen] = useState(false);
  // An empty answer is the child's Don't know: nothing to re-grade.
  const dontKnow = answer.judge === 'dont-know' || !String(answer.typed ?? '').trim();
  const savedVerdict = answer.regraded?.pass;
  return (
    <li className="teacher-card-ladder__typed">
      <SchoolButton variant="plain"
        type="button"
        className="teacher-card-ladder__typed-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title={`${answer.score != null ? `score ${answer.score}` : 'unscored'} · ${answer.reason ?? ''}`}
      >
        {answer.day} · {dontKnow ? 'Don\u2019t know' : `“${answer.typed}”`}{typeof savedVerdict === 'boolean' ? ` · Regraded to ${savedVerdict ? 'Pass' : 'Fail'}` : null}
      </SchoolButton>
      {open && (
        <div className="teacher-card-ladder__typed-detail">
          <p>
            Score {answer.score ?? '—'} · judged by {answer.judge ?? 'unknown'}
            {answer.reason ? ` — ${answer.reason}` : ''}
          </p>
          {!dontKnow && <div className="teacher-action-row">
            <SchoolButton variant="plain" type="button" aria-label={`Pass ${term} answer ${answer.typed}`} disabled={busy} onClick={() => onRegrade(answer, true)}>Pass</SchoolButton>
            <SchoolButton variant="plain" type="button" aria-label={`Fail ${term} answer ${answer.typed}`} disabled={busy} onClick={() => onRegrade(answer, false)}>Fail</SchoolButton>
          </div>}
          {error && <p className="teacher-panel__error">{error}</p>}
        </div>
      )}
    </li>
  );
}

/**
 * This week's dictation (spec 2026-11-06): the tagged week, a warning when
 * it is not exactly ten words, the words waiting on a grown-up (a recording,
 * or a place in the deck), and each list word's step and blind passes.
 */
export function dictationLine(d) {
  if (!d) return null;
  return d.done ? 'ready ✓' : `${d.step} · ${d.blindPasses}/2 blind`;
}

function DictationSummary({ dictation, words }) {
  if (!dictation) return null;
  const listed = words.filter((word) => word.dictation);
  return (
    <section className="teacher-card-ladder__dictation" aria-label="Dictation">
      <h3 className="teacher-card-ladder__pool-title">Dictation · {dictation.week}</h3>
      {dictation.unavailable && <p className="teacher-panel__error">The progress file for this week is unreadable.</p>}
      {dictation.countWarning && <p className="teacher-panel__error">{dictation.count} words tagged — a week should have 10.</p>}
      {(dictation.needsRecording ?? []).length > 0 && <p className="teacher-panel__error">Needs its recording: {dictation.needsRecording.join(', ')}</p>}
      {(dictation.unknown ?? []).length > 0 && <p className="teacher-panel__error">Not in this deck: {dictation.unknown.join(', ')}</p>}
      {!dictation.unavailable && <p className="teacher-muted">{dictation.ready ? 'Ready — every word written blind twice.' : `${dictation.remaining} of ${dictation.total} words left.`}</p>}
      {listed.length > 0 && (
        <ul className="teacher-card-ladder__dictation-words">
          {listed.map((word) => (
            <li key={word.wordId}><span lang="ko">{word.term}</span> — <span>{dictationLine(word.dictation)}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}

function WordCard({ word, cards, learnerId, deckId, run, busy, errors }) {
  const cardLadderAdminApi = useCardLadderAdminApi();
  const [controlsOpen, setControlsOpen] = useState(false);
  const [stagePick, setStagePick] = useState(String(word.stage ?? 0));
  // Every write re-reads the deck, and a refetch can change this word's
  // stage out from under a picker nobody has touched yet (a Reset from a
  // moment ago, another teacher's edit, mark-mastered elsewhere). The picker
  // must follow the server, not freeze at whatever it was seeded with on the
  // first render.
  useEffect(() => { setStagePick(String(word.stage ?? 0)); }, [word.stage]);
  const resetKey = `reset:${word.wordId}`;
  const masteredKey = `mastered:${word.wordId}`;
  const excludeKey = `exclude:${word.wordId}`;
  const regradeKey = (answer) => `regrade:${word.wordId}:${answer.day}:${answer.itemId}`;

  // Reset wipes the word's ladder history, so it arms first and writes only
  // on the second tap (ReviewQueueView's `voiding` arm).
  const [resetArmed, setResetArmed] = useState(false);
  const reset = async () => {
    const saved = await run(resetKey, ({ actorId }) => cardLadderAdminApi.reset({
      learnerId, deckId, wordId: word.wordId, actorId,
    }));
    if (saved) setResetArmed(false);
  };

  const markMastered = () => run(masteredKey, ({ actorId }) => cardLadderAdminApi.markMastered({
    learnerId, deckId, wordId: word.wordId, stage: Number(stagePick), actorId,
  }));

  const toggleExclude = () => run(excludeKey, ({ actorId }) => cardLadderAdminApi.exclude({
    learnerId, deckId, wordId: word.wordId, excluded: !word.excluded, actorId,
  }));

  // The judgement cache is shared by every learner studying this package
  // (card-ladder.md "Grown-up word controls") — a wrong Fail on an answer the
  // engine already scored `exact` mis-grades that same typed string for
  // every OTHER child too, not just this one. Only Fail asks, and only for
  // `exact`: Pass never disagrees with an exact match, and a non-exact judge
  // (`model`/`distance`/`fallback`/`wrong-script` — `no-hangul` on older days — /`guard`) was already uncertain.
  const regrade = (answer, pass) => {
    if (!pass && answer.judge === 'exact' && !window.confirm(
      `“${answer.typed}” was judged an exact match, and re-grading a shared word affects every learner studying this package. Mark it wrong anyway?`,
    )) return;
    run(regradeKey(answer), ({ actorId }) => cardLadderAdminApi.regrade({
      learnerId, deckId, day: answer.day, itemId: answer.itemId, pass, actorId,
    }));
  };

  const rowError = errors[resetKey] || errors[masteredKey] || errors[excludeKey];
  const term = word.term;

  return (
    <li className="teacher-card-ladder__row" data-excluded={word.excluded ? 'true' : 'false'}>
      <header className="teacher-card-ladder__word-head">
        <div><h3>{word.term}</h3>{word.gloss && <p>{word.gloss}</p>}</div>
        <StateChip word={word} cards={cards} />
      </header>
      <dl className="teacher-card-ladder__facts">
        <div><dt>Stage</dt><dd>{word.stage ?? '—'}</dd></div>
        <div><dt>Due</dt><dd>{humanDate(word.dueDay) ?? '—'}</dd></div>
        <div><dt>Miss streak</dt><dd>{word.missStreak ?? 0}</dd></div>
      </dl>
      {(word.tricky || word.excluded) && (
        <p className="teacher-card-ladder__flags">{[word.tricky && 'Tricky', word.excluded && 'Excluded'].filter(Boolean).join(' · ')}</p>
      )}
      <div className="teacher-card-ladder__answers">
        {word.recentTyped?.length ? (
          <ul className="teacher-card-ladder__typed-list">
            {word.recentTyped.map((answer) => (
              <TypedAnswer
                key={`${answer.day}:${answer.itemId}`}
                term={term}
                answer={answer}
                busy={busy === regradeKey(answer)}
                error={errors[regradeKey(answer)]}
                onRegrade={regrade}
              />
            ))}
          </ul>
        ) : <span className="teacher-muted">No typed answers yet.</span>}
      </div>
      <SchoolButton variant="secondary" density="compact" type="button" className="teacher-card-ladder__controls-toggle"
        aria-expanded={controlsOpen} onClick={() => { setControlsOpen(!controlsOpen); setResetArmed(false); }}>
        Word controls
      </SchoolButton>
      {controlsOpen && <div className="teacher-card-ladder__actions">
        <div className="teacher-action-row">
          {resetArmed ? (
            <>
              <p className="teacher-card-ladder__reset-note">Reset <strong>{term}</strong>? This marks it New and clears its review schedule.</p>
              <SchoolButton variant="plain" type="button" aria-label={`Confirm reset ${term}`} disabled={busy === resetKey} onClick={reset}>Confirm reset</SchoolButton>
              <SchoolButton variant="plain" type="button" aria-label={`Cancel reset ${term}`} onClick={() => setResetArmed(false)}>Cancel</SchoolButton>
            </>
          ) : (
            <SchoolButton variant="plain" type="button" aria-label={`Reset ${term}`} disabled={busy === resetKey} onClick={() => setResetArmed(true)}>Reset</SchoolButton>
          )}
          <label className="teacher-card-ladder__stage-pick">
            Mastered stage
            <SchoolSelect
              aria-label={`Mastered stage for ${term}`}
              value={stagePick}
              onChange={(event) => setStagePick(event.target.value)}
            >
              {STAGES.map((stage) => <option key={stage} value={stage}>{stage}</option>)}
            </SchoolSelect>
          </label>
          <SchoolButton variant="plain" type="button" aria-label={`Mark ${term} mastered`} disabled={busy === masteredKey} onClick={markMastered}>Mark mastered</SchoolButton>
          <SchoolButton variant="plain" type="button" aria-label={`${word.excluded ? 'Include' : 'Exclude'} ${term}`} disabled={busy === excludeKey} onClick={toggleExclude}>
            {word.excluded ? 'Include' : 'Exclude'}
          </SchoolButton>
        </div>
        {rowError && <p className="teacher-panel__error">{rowError}</p>}
      </div>}
    </li>
  );
}

/**
 * Every deck the learner has ever drawn new words from. Only a deck the
 * server names in `droppableDecks` gets the button — the server refuses to
 * drop the CURRENT deck (this panel's own `deckId`) or one still actively
 * enrolled, so offering the button everywhere just to have it refused would
 * be a control that lies about what it can do. The rest are named with why
 * they can't be dropped, not silently hidden.
 */
function DeckPool({ decksSeen, droppableDecks, learnerId, deckId, deckLabel, run, busy, errors }) {
  const cardLadderAdminApi = useCardLadderAdminApi();
  if (!decksSeen?.length) return null;
  const droppable = new Set(droppableDecks ?? []);
  const key = (id) => `drop-deck:${id}`;
  const drop = (dropDeckId) => run(key(dropDeckId), ({ actorId }) => cardLadderAdminApi.dropDeck({
    learnerId, deckId, dropDeckId, actorId,
  }));
  return (
    <div className="teacher-card-ladder__pool">
      <h3 className="teacher-card-ladder__pool-title">New-word pool</h3>
      <ul className="teacher-card-ladder__pool-list">
        {decksSeen.map((id) => (
          <li key={id}>
            <span>{deckLabel(id)}</span>
            {droppable.has(id) ? (
              <SchoolButton variant="plain" type="button" aria-label={`Drop ${deckLabel(id)} from pool`} disabled={busy === key(id)} onClick={() => drop(id)}>Drop from pool</SchoolButton>
            ) : (
              <span className="teacher-muted">{id === deckId ? 'current' : 'assigned'}</span>
            )}
            {errors[key(id)] && <p className="teacher-panel__error">{errors[key(id)]}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const fmt = (value) => (value === null || value === undefined ? '—' : String(value));

/**
 * One applied change in the tuning history. Undo is offered only when the
 * server says the change is still the setting's latest and still in force
 * (`undoable`); an undone change says so instead.
 */
function AppliedChange({ change, day, onUndo, busy, error, nameOf }) {
  const what = `${change.setting} ${fmt(change.from)} → ${fmt(change.to)}`;
  return (
    <li className="teacher-card-ladder__tuning-change">
      <span>{what}</span>
      {change.reason ? <span className="teacher-muted"> — {change.reason}</span> : null}
      {change.undone ? (
        <span className="teacher-muted"> · undone {humanDate(change.undone.day) ?? change.undone.day} by {nameOf(change.undone.actorId)}</span>
      ) : change.undoable ? (
        <SchoolButton variant="plain" type="button" aria-label={`Undo ${what} on ${humanDate(day) ?? day}`} disabled={busy} onClick={() => onUndo(change)}>Undo</SchoolButton>
      ) : null}
      {error && <p className="teacher-panel__error">{error}</p>}
    </li>
  );
}

/**
 * The tuning agent for this learner × package (card-ladder.md "Tuning"):
 * each tunable's current value against its default and bounds, the last
 * run's status and notes, and the history with Undo per applied change.
 * Its own fetch: a tuning read that fails must not take the word table with it.
 */
function TuningSection({ learnerId, deckId, actorId, rawRun, busy, errors, nameOf }) {
  const cardLadderAdminApi = useCardLadderAdminApi();
  const record = usePanelFetch(() => cardLadderAdminApi.tuning(learnerId, deckId, actorId), {
    deps: [learnerId, deckId, actorId],
    panel: `${PANEL}:tuning`,
    notFoundAs: 'unavailable',
  });
  const data = record.data;
  const key = (day, setting) => `undo:${day}:${setting}`;
  const undo = (day, change) => rawRun(key(day, change.setting), ({ actorId: actor }) => cardLadderAdminApi.undoTuning({
    learnerId, deckId, setting: change.setting, actorId: actor,
  }), {
    onSuccess: () => { teacherLog.write('saved', { panel: PANEL, learnerId, deckId, key: key(day, change.setting) }); record.retry(); },
  });
  let body;
  if (record.state === 'loading') body = <p className="teacher-muted">Loading tuning…</p>;
  else if (!data) body = <p className="teacher-muted">Tuning is not available for this deck.</p>;
  else {
    const last = data.last;
    body = (
      <>
        <p className="teacher-card-ladder__tuning-last">
          {last ? (
            <>Last tuned {humanDate(last.day) ?? last.day}: <strong>{last.status ?? (last.error ? 'failed' : '—')}</strong></>
          ) : 'Not tuned yet.'}
        </p>
        {last?.notes?.length ? (
          <ul className="teacher-card-ladder__tuning-notes">{last.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        ) : null}
        <ul className="teacher-card-ladder__settings" aria-label="Tuning settings">
          {(data.settings ?? []).map(row => (
            <li key={row.setting} data-tuned={row.tuned ? 'true' : 'false'}>
              <h4>{TUNING_LABEL[row.setting] ?? row.setting}</h4>
              <dl className="teacher-card-ladder__facts">
                <div><dt>Current</dt><dd>{fmt(row.current)}</dd></div>
                <div><dt>Default</dt><dd>{fmt(row.default)}</dd></div>
                <div><dt>Bounds</dt><dd>{fmt(row.min)}–{fmt(row.max)}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
        {data.history?.length ? (
          <ol className="teacher-card-ladder__tuning-history">
            {data.history.map((entry, index) => (
              <li key={`${entry.day}:${index}`}>
                <span>{humanDate(entry.day) ?? entry.day} · {entry.undo ? `grown-up undo by ${nameOf(entry.actorId)}` : (entry.status ?? (entry.error ? 'failed' : '—'))}</span>
                {entry.error ? <span className="teacher-muted"> — {entry.error}</span> : null}
                {entry.applied?.length ? (
                  <ul>
                    {entry.applied.map((change) => (
                      <AppliedChange
                        key={change.setting}
                        change={change}
                        day={entry.day}
                        busy={busy === key(entry.day, change.setting)}
                        error={errors[key(entry.day, change.setting)]}
                        onUndo={(c) => undo(entry.day, c)}
                        nameOf={nameOf}
                      />
                    ))}
                  </ul>
                ) : null}
                {entry.dropped?.length ? (
                  <p className="teacher-muted">
                    Held back: {entry.dropped.map((row) => `${row.setting} → ${fmt(row.to)} (${row.brake})`).join(', ')}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        ) : <p className="teacher-muted">No tuning history yet.</p>}
      </>
    );
  }
  return (
    <section className="teacher-card-ladder__tuning" aria-labelledby={`tuning-${deckId}`}>
      <h3 id={`tuning-${deckId}`} className="teacher-card-ladder__pool-title">Tuning</h3>
      {body}
    </section>
  );
}

/**
 * @param {object} props
 * @param {string} props.learnerId
 * @param {string} props.deckId - the enrollment's `deckId`; the read walks
 *   every deck the learner has ever seen, not only this one, but every write
 *   is scoped through this deck so the teacher gate can attribute it.
 * @param {string} [props.title] - the enrollment's own `title`, falling back
 *   to words made from the deck id when the plan never named one.
 * @param {Object<string,string>} [props.deckTitles] - deck id → title for the
 *   learner's other card-ladder enrollments, so the new-word pool names them.
 */
export default function CardLadderWordsPanel({ learnerId, deckId, title = null, deckTitles = {} }) {
  const cardLadderAdminApi = useCardLadderAdminApi();
  // The GET is teacher-gated: TeacherGate.assert checks isAdult(userId), so
  // an actorId-less read is refused with a 403. `useTeacherProfileOptional`
  // (not the throwing `useTeacherProfile`) because a fetch, unlike a write,
  // must not crash a screen it is mounted on outside the console.
  const profile = useTeacherProfileOptional();
  const actorId = profile?.currentTeacher?.id ?? null;
  // Who undid a change, by the roster's display name — never the raw id.
  const nameOf = (id) => (profile?.teachers ?? []).find((teacher) => teacher.id === id)?.name
    ?? (profile?.currentTeacher?.id === id ? profile?.currentTeacher?.name : null)
    ?? 'a grown-up';
  const record = usePanelFetch(() => cardLadderAdminApi.words(learnerId, deckId, actorId), {
    deps: [learnerId, deckId, actorId],
    panel: PANEL,
    notFoundAs: 'unavailable',
    isEmpty: (data) => !(data?.words ?? []).length,
  });
  const { run: rawRun, busy, errors } = useTeacherWrite({ panel: PANEL });

  // Every write re-reads the deck instead of guessing what it changed
  // (ReadingShelfPanel's contract). Wrapping `run` here, rather than passing
  // `record.retry` into every caller, keeps that rule in one place.
  const run = (key, call) => rawRun(key, call, {
    onSuccess: () => { teacherLog.write('saved', { panel: PANEL, learnerId, deckId, key }); record.retry(); },
  });

  const words = record.data?.words ?? [];
  const [query, setQuery] = useState('');
  const search = query.trim().normalize('NFC').toLocaleLowerCase();
  const visibleWords = search ? words.filter(word => [word.term, word.gloss].some(value =>
    String(value ?? '').normalize('NFC').toLocaleLowerCase().includes(search))) : words;
  const decksSeen = record.data?.decksSeen ?? [];
  const droppableDecks = record.data?.droppableDecks ?? [];
  // A pool deck by its enrollment title. A deck the learner has left has no
  // enrollment to name it, so its id's last segment reads as words instead
  // ("language/korean/week-02-food" → "Week 02 Food").
  const deckLabel = (id) => deckTitles[id]
    ?? (id === deckId ? title : null)
    ?? labelize(String(id).split('/').pop());

  return (
    <PanelFrame
      title={deckLabel(deckId)}
      state={record.state}
      retry={record.retry}
      emptyCopy="No words recorded yet for this deck."
      unavailableCopy="Card ladder is not available on this install."
    >
      <div className="teacher-card-ladder">
        <DictationSummary dictation={record.data?.dictation ?? null} words={words} />
        {(words.length > 1 || query) && (
          <label className="teacher-card-ladder__search">
            Find a word
            <input type="search" value={query} onChange={event => setQuery(event.target.value)} />
          </label>
        )}
        {visibleWords.length ? (
          <ul className="teacher-card-ladder__words" aria-label="Deck words">
            {visibleWords.map(word => (
              <WordCard key={word.wordId} word={word} cards={record.data?.cards} learnerId={learnerId} deckId={deckId} run={run} busy={busy} errors={errors} />
            ))}
          </ul>
        ) : <p className="teacher-muted" role="status">No words match your search.</p>}
        <DeckPool decksSeen={decksSeen} droppableDecks={droppableDecks} learnerId={learnerId} deckId={deckId} deckLabel={deckLabel} run={run} busy={busy} errors={errors} />
        <TuningSection learnerId={learnerId} deckId={deckId} actorId={actorId} rawRun={rawRun} busy={busy} errors={errors} nameOf={nameOf} />
      </div>
    </PanelFrame>
  );
}

/**
 * The learner's card-ladder enrollments, out of `GET /lifecycle/assignments`'s
 * `programs` array (same shape `AssignmentsView`/`readingPrograms.js` read):
 * `{programId: 'flashcards', deckId, title, policy: {mode: 'card-ladder'}, schedule}`.
 * A `flashcards` entry without `policy.mode === 'card-ladder'` (or its
 * pre-rename alias `word-ladder`) is an ordinary
 * flashcard deck and does not belong on this tab.
 */
export function cardLadderEnrollments(programs) {
  return (Array.isArray(programs) ? programs : [])
    .filter((entry) => entry?.programId === 'flashcards' && isCardLadderPolicy(entry?.policy) && entry?.deckId);
}
