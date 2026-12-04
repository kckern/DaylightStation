import { SubmitButton } from '#frontend/lib/ui/SubmitButton.jsx';
import { SchoolActivityFrame } from '../../portal/SchoolActivityFrame.jsx';
import { useSchoolCommandListener } from '../../portal/useSchoolCommands.js';
import { useLanguageApi } from '../../runtime/useSchoolFeatureApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { languageLog } from "./languageLog.js";
import { useCapabilities } from "./useCapabilities.js";
import { useRungStall } from "./useRungStall.js";
import RepetitionRung from "./rungs/RepetitionRung.jsx";
import TypedRung from "./rungs/TypedRung.jsx";
import RecordingRung from "./rungs/RecordingRung.jsx";
import ReviewPanel from "./ReviewPanel.jsx";
import PacingControl from "./PacingControl.jsx";
import DeviceSettings from "./DeviceSettings.jsx";
import { languageName } from "./languageNames.js";
import ReadingPips from "../../reading/ReadingPips.jsx";
import ProfileAvatar from "../../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import Icon from "../../home/icons/Icon.jsx";
import "./SentenceLadder.scss";

const RUNG_LABELS = {
  repetition: 'Repetition',
  dictation: 'Dictation',
  recording: 'Recording',
  interpretation: 'Interpretation',
};
/** The order a sentence climbs; the ladder is drawn in it whatever the chain omits. */
const RUNG_ORDER = ['repetition', 'dictation', 'recording', 'interpretation'];

/**
 * How many pips a rung may draw before it gives up and prints the count.
 *
 * `ReadingPips` defaults to 8 and that default is RIGHT where it was written:
 * the reading shelf asks "how many books do I still owe", a child answers it by
 * counting, and counting stops working somewhere around nine. This rail is not
 * asking that. Fifteen pips here are a progress TEXTURE — how far along the
 * rung is, read as the shape of a row rather than as a number — so the limit
 * that protects counting does not apply, and 15 is the default day's pace.
 *
 * The ceiling is the RAIL, not the eye: fifteen 0.5rem discs at a 0.22rem gap
 * measure 169px inside a column that is 179px wide at its narrowest. See
 * `.lang-ladder__pips`, where the arithmetic lives. Past this — a 25- or
 * 50-a-day pace — the row would overflow, so it degrades to the count in text.
 *
 * This was a live defect, not a tuning choice: at the default of 8 EVERY rung
 * of a 15-sentence day fell back to text, and with `--pip-label-size` unset
 * that text rendered at 4.4vh in the accent green over three wrapped lines.
 * The rail had never once drawn a pip.
 */
const LADDER_MAX_PIPS = 15;

/**
 * Whose session this is, as a name rather than an id.
 *
 * The rail had no owner on it at all. On a shared living-room panel that is a
 * real question — a child walks up to a half-climbed ladder and cannot tell
 * whether the fifteen sentences on it are theirs or their sibling's, and the
 * only way to find out was to start answering.
 *
 * Derived from the learner id, because that is the only identity this program
 * is given: the School shell mounts it with `userId` and nothing else. Ids in
 * this household are `first` or `first-last`, so title-casing the segments is
 * the whole transformation. `ProfileAvatar` beside it carries the real
 * portrait, which is what a pre-reader actually recognises; the words are for
 * the adult and the screen reader.
 */
function learnerLabel(userId) {
  if (!userId) return null;
  return userId.split(/[-_.\s]+/).filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * What a rung this device cannot climb is actually short of — the text under a
 * dimmed rung. It used to be one hardcoded line, "Needs a microphone", printed
 * whatever the rung wanted: the yellow-room tablet has a mic and an
 * English-only keyboard, so the rung it blocks is DICTATION, and the card sent
 * the child hunting for a microphone already in their hands. The server now
 * says which capability is missing (`missingCreditNeeds`), because the ladder
 * domain is the one place that mapping lives.
 */
function needNote(need) {
  const names = alternativeNames(need);
  // A rung the server could not explain still says something true: it is out of
  // reach here. Silence would leave a dimmed rung with no reason at all, and a
  // requirement can arrive with nothing printable in it (see below).
  if (names.length === 0) return 'Not available on this device';
  // "or", never "and". A requirement is met by ANY ONE of its alternatives —
  // interpretation can be typed in English OR spoken — and a card listing both
  // as though a child had to find both would send them off for a keyboard they
  // do not need.
  return `Needs ${names.join(' or ')}`;
}

/**
 * Each alternative in words, skipping any that cannot be named.
 *
 * A textInput requirement can arrive naming no language: `resolveRole` yields
 * null when the corpus's languages map has no entry for the rung's role, and
 * the wrapper object around that null is still truthy, so it survives every
 * check upstream and reaches here intact. Dropped rather than printed — a child
 * must never be shown a card reading "Needs a null keyboard". Dropping it
 * rather than failing the whole note also matters now that a requirement has
 * more than one alternative: the printable half still tells them what to do.
 *
 * No matching server-side warning, deliberately: a corpus that cannot name
 * both its languages is refused outright by `validateCorpus`, so this shape
 * cannot come from a validated corpus. What it CAN come from is the payload —
 * an older server, a truncated response — which is exactly why the guard
 * belongs on this side and not there. The same reasoning accepts a bare
 * `{kind}` with no `anyOf`: that is what a server predating alternatives sends.
 */
function alternativeNames(need) {
  return alternativesOf(need)
    .map((alt) => {
      if (alt?.kind === 'microphone') return 'a microphone';
      if (alt?.kind === 'textInput' && alt.language) return `${anArticle(languageName(alt.language))} keyboard`;
      return null;
    })
    .filter(Boolean);
}

/** Requirements old and new, as one list. */
function alternativesOf(need) {
  if (Array.isArray(need?.anyOf)) return need.anyOf;
  return need?.kind ? [need] : [];
}

/** "an English keyboard", "a Korean keyboard" — the note reads as a sentence. */
function anArticle(word) {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}

/**
 * The same requirement as one short token, for the log store rather than for a
 * child: `microphone`, `textInput:KR`, or `unspecified`. The note above is a
 * sentence and would be a poor thing to group or count by; this is what a
 * `stats by` reads when someone asks which capability is blocking the most
 * children on the most devices.
 *
 * Alternatives are SORTED and joined with `|`. The ladder has few of them and
 * a stable order makes `microphone|textInput:EN` one countable thing; built in
 * payload order it would be two strings for one situation and group as two.
 */
function needTag(need) {
  const parts = alternativesOf(need).map((alt) => {
    if (alt?.kind === 'microphone') return 'microphone';
    if (alt?.kind === 'textInput') return `textInput:${alt.language ?? 'unnamed'}`;
    return null;
  }).filter(Boolean);
  if (parts.length === 0) return 'unspecified';
  return [...parts].sort().join('|');
}

/**
 * The sentence-ladder program shell (design §5).
 *
 * Owns the day: fetches it, walks the learner rung by rung through the chain
 * the server says this device supports, and re-fetches after each save so the
 * queue stays derived rather than mirrored in component state. That re-fetch
 * is the whole point — the 2016 app kept a client-side copy of the queue and
 * that is precisely what desynchronised.
 *
 * Requires an identified learner. A guest produces no records, so the program
 * shows a sign-in prompt rather than a drill that silently discards work.
 */
export default function SentenceLadderProgram({
  userId, corpusId, studyGrant, onSignIn, onExit = null, locked = false, preview = false,
  /**
   * The course's languages, when the caller already has them (SchoolApp's
   * course list does). With them the FIRST day request carries what this
   * device can type; without them the program has to ask once blind, learn
   * the languages from that day, and ask again.
   */
  languages: courseLanguages = null,
}) {
  const languageApi = useLanguageApi();
  // ONE ID FOR THE WHOLE RUN, minted during RENDER rather than in an effect.
  //
  // Every `languageLog` event and every outbound request carries it, so a
  // child's session reads back from the log store as one thing —
  // `context.runId:"<id>"` — frontend and backend interleaved, instead of a
  // pile of events matched up by learner and timestamp.
  //
  // It cannot live in an effect. The day-load effect is DECLARED above the
  // mount effect and effects run in declaration order, so a `startRun()` there
  // would fire after the first request had already gone out uncorrelated —
  // losing exactly the event most worth having when a session fails at the
  // start. `useMemo` runs during render, before any effect, which is the only
  // place early enough. Re-mints per learner/corpus: a different child or a
  // different course is a different run.
  //
  // The run is also the sitting's TRACE: its events carry learnerId, corpus
  // and (once loaded) the day number, plus their order — see `languageLog`.
  useMemo(() => languageLog.startRun({ learnerId: userId ?? null, corpus: corpusId ?? null }), [userId, corpusId]);

  const [day, setDay] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | retrying | ready | error | empty
  const [loadError, setLoadError] = useState(null);
  const [activeRung, setActiveRung] = useState(null);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [saveFailure, setSaveFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rolling, setRolling] = useState(false);
  const [readingNewDay, setReadingNewDay] = useState(false);
  const [pendingPace, setPendingPace] = useState(null);
  const pacingInFlight = useRef(false);
  const [rollIssue, setRollIssue] = useState(null);
  const rollInFlight = useRef(false);
  const [tab, setTab] = useState('study'); // study | review
  // The sentence a child has finished but has not yet left, as {rung, seq}.
  // Repetition is the one rung with nothing to submit, so "done" used to mean
  // "gone": the save re-derived the queue, the next sentence took its place,
  // and a timer played it 350ms later. The sentence they had just heard could
  // not be heard again. Holding it here is what turns a conveyor belt into a
  // choice — the hold has to live in the parent because it is the PARENT's
  // queue that swaps the sentence out.
  const [held, setHeld] = useState(null);
  // The sentence a child has ASKED for by pressing Next, as {rung, seq}. It
  // starts playing on arrival: Next has to mean what it says, and a child who
  // then had to find Play would be pressing two buttons for one intention. The
  // tap on Next is the gesture behind it — which is the whole difference from
  // the auto-advance this replaced, where sentence followed sentence with no
  // gesture at all and so could be neither chosen nor gone back to.
  const [playOnArrival, setPlayOnArrival] = useState(null);
  const loadGeneration = useRef(0);
  const loadController = useRef(null);
  const progressEmission = useRef(null);

  const languages = day?.corpus?.languages ?? courseLanguages;
  const {
    capabilities, ready: capsReady, toggleLanguage, toggleMicrophone, hasHardwareKeyboard,
  } = useCapabilities(corpusId, languages);

  const load = useCallback(async () => {
    if (!corpusId || (!preview && (!userId || !studyGrant))) return;
    const generation = ++loadGeneration.current;
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    // The START of a load, not only its outcome. A day that never arrives
    // leaves a child looking at "Loading…" and leaves the store with nothing
    // at all — no line to say the request was even attempted, which reads
    // identically to a program that never opened. It carries the capabilities
    // the request was made WITH, because those decide which rungs come back:
    // a session that arrives short of a rung is answered here, not guessed at.
    const startedAt = Date.now();
    languageLog.programStep('day-loading', {
      corpus: corpusId,
      preview,
      microphone: capabilities.microphone,
      textInput: capabilities.textInput,
    });
    let reply;
    try {
      reply = preview
        ? await languageApi.previewDay(corpusId, capabilities, controller.signal)
        : await languageApi.day(userId, corpusId, capabilities, studyGrant, controller.signal);
    } catch {
      reply = { ok: false, status: 0 };
    }
    if (generation !== loadGeneration.current) return;
    const { ok, status: httpStatus, data } = reply;
    if (!ok || !Array.isArray(data?.queue) || !data?.summary) {
      languageLog.programError('day-failed', {
        corpus: corpusId, status: httpStatus, ms: Date.now() - startedAt,
      });
      setLoadError(httpStatus ?? 0);
      setStatus('error');
      return;
    }
    languageLog.setTraceContext({ day: data.day ?? null });
    setDay(data);
    setLoadError(null);
    setReadingNewDay(false);
    setStatus(data.queue.length === 0 ? 'empty' : 'ready');
    languageLog.program('day-loaded', {
      corpus: corpusId,
      day: data.day,
      total: data.summary.total,
      done: data.summary.done,
      // What the ladder will actually offer, beside how long it took to say so.
      chain: data.chain ?? [],
      blocked: data.missingCreditRungs ?? [],
      ms: Date.now() - startedAt,
    });
  }, [userId, corpusId, capabilities, studyGrant, preview, languageApi]);

  useEffect(() => {
    languageLog.program('mounted', { corpus: corpusId, userId });
    return () => {
      loadGeneration.current += 1;
      loadController.current?.abort();
      languageLog.program('unmounted', { corpus: corpusId });
      // Close the run LAST, so 'unmounted' is still correlated. Anything this
      // module logs afterwards is genuinely outside a session and should say so
      // by carrying no run id, rather than being filed under the last one.
      languageLog.endRun();
    };
  }, [corpusId, userId]);

  useEffect(() => {
    // THE BLIND FIRST LOAD, only when the languages are unknown. It used to run
    // on every mount, and on the Portal every launch went out with
    // `textInput: []`: the server withheld dictation, the ladder landed on a
    // rung chosen from a chain without it, a false `rung-blocked` was logged,
    // and the day was fetched again a moment later once the keyboard counted
    // (found live 2026-09-14, every Portal launch that day). Given the
    // course's languages the capabilities are known before anything is asked.
    if (!capsReady && day === null && !courseLanguages) {
      // First load runs without capabilities so we can learn the corpus's
      // languages; the hook needs them to pick a sensible text-input default.
      load();
      return;
    }
    if (capsReady) load();
  }, [capsReady, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!day) return;
    const current = day.summary || { total: 0, done: 0 };
    const settled = current.done === current.total;
    const empty = current.total === 0;
    const blocked = settled && (day.missingCreditRungs?.length ?? 0) > 0;
    const key = `${day.day}:${current.done}:${current.total}:${empty}:${blocked}`;
    if (progressEmission.current === key) return;
    progressEmission.current = key;
    languageLog.program('progress', {
      corpus: corpusId,
      day: day.day,
      done: current.done,
      total: current.total,
      complete: settled && !blocked,
      empty,
      blockedByDevice: blocked,
    });
  }, [corpusId, day]);

  // Group the queue by rung, in the order the server's chain reports. Rungs
  // absent from the chain never appear, so a blocked rung cannot be selected.
  const groups = useMemo(() => {
    if (!day) return [];
    return (day.chain || [])
      .map((rung) => ({
        rung,
        label: RUNG_LABELS[rung] || rung,
        items: day.queue.filter((e) => e.rung === rung),
      }))
      .filter((g) => g.items.length > 0);
  }, [day]);

  // Land on the first rung with work outstanding rather than always the first
  // rung — resuming mid-day should not replay finished work.
  useEffect(() => {
    // A held sentence pins the ladder too. Without this, finishing the LAST
    // sentence of a rung moved the ladder to the next rung before the child
    // could choose, which is the same auto-advance wearing a different hat.
    if (held) return;
    if (!groups.length) { setActiveRung(null); return; }
    const stillValid = groups.some((g) => g.rung === activeRung && g.items.some((i) => !i.done));
    if (stillValid) return;
    const nextGroup = groups.find((g) => g.items.some((i) => !i.done)) || groups[0];
    // WHY the learner is standing on this rung, not merely which one. A first
    // landing above the foot of the ladder means today already had work done in
    // it — "they came back" rather than "the ladder started them here" — and a
    // change once a rung was already held means the one they were on ran out.
    // Told apart, a report of "it started me in the wrong place" is answerable.
    languageLog.rungLanded({
      rung: nextGroup.rung,
      reason: activeRung ? 'rung-cleared' : (nextGroup.rung === groups[0].rung ? 'first' : 'resume'),
      pending: nextGroup.items.filter((i) => !i.done).length,
      of: nextGroup.items.length,
    });
    setActiveRung(nextGroup.rung);
  }, [groups, held]); // eslint-disable-line react-hooks/exhaustive-deps

  // Let go when the child leaves the rung, or when the day rolls: a stale hold
  // must never pin a sentence that is no longer the queue's to give.
  useEffect(() => { setHeld(null); }, [activeRung, day?.day]);

  // A request to play carries a gesture, and a gesture does not survive leaving
  // the surface. Cleared on the way out — including to the Review shelf — so
  // coming back never plays a sentence nobody just asked for.
  useEffect(() => { setPlayOnArrival(null); }, [activeRung, day?.day, tab]);

  const group = groups.find((g) => g.rung === activeRung) || null;
  const pending = group ? group.items.filter((i) => !i.done) : [];
  // The held sentence outranks the queue. Matched on rung as well as seq: a seq
  // is a SENTENCE, and the same sentence appears at every rung it climbs, so a
  // hold checked by number alone would pin the wrong rung's copy of it.
  const heldEntry = held && held.rung === activeRung
    ? group?.items.find((i) => i.seq === held.seq) ?? null
    : null;
  const entry = heldEntry ?? pending[0] ?? null;
  // Whatever comes after what is on screen — so the preload stays a sentence
  // ahead while a finished one is being held.
  const nextEntry = (heldEntry ? pending[0] : pending[1]) || null;

  // `rung.stalled` at 45s/120s of no key or touch on the sentence in front of
  // the learner. The recording rung reports its own phase into the ref, so a
  // stall says whether they sat at a live mic, a review, or an idle Record.
  const rungPhaseRef = useRef(null);
  useEffect(() => { rungPhaseRef.current = null; }, [activeRung, entry?.seq]);
  useRungStall({
    rung: tab === 'study' && entry ? activeRung : null,
    seq: tab === 'study' && entry ? entry.seq : null,
    phaseRef: rungPhaseRef,
  });

  // A dimmed rung, recorded once per day it is dimmed on. This is the line that
  // answers "why did it not let me record" without anyone having to stand at
  // the device: it names the rung AND the capability the server said was
  // missing, which is the thing a grown-up then goes and changes. Deduplicated
  // on the day and the rung set, because it is a rendered state, not an event —
  // every re-render would otherwise repeat it.
  const blockedEmission = useRef(null);
  useEffect(() => {
    const rungs = day?.missingCreditRungs ?? [];
    if (!day || rungs.length === 0) return;
    const key = `${day.day}:${rungs.join(',')}`;
    if (blockedEmission.current === key) return;
    blockedEmission.current = key;
    languageLog.capability('rung-blocked', {
      corpus: corpusId,
      day: day.day,
      rungs,
      needs: Object.fromEntries(rungs.map((rung) => [rung, needTag(day.missingCreditNeeds?.[rung])])),
    });
  }, [corpusId, day]);

  // The extra-practice banner. A day topped up with second passes over its own
  // new sentences shows the same sentence three times in a sitting, which is
  // the single most reported "it repeated itself" — and until now the surface
  // said so to the child and to nobody else.
  useEffect(() => {
    if (!entry?.practice) return;
    languageLog.rung('practice', { rung: entry.rung, seq: entry.seq });
  }, [entry?.rung, entry?.seq, entry?.practice]); // eslint-disable-line react-hooks/exhaustive-deps

  const audioUrl = useCallback(
    (seq, lang) => languageApi.audioUrl(corpusId, seq, lang),
    [corpusId, languageApi],
  );

  // Every tab change goes through here so the move is recorded once, with what
  // it moved away from. A child who spends a session on the Review shelf and
  // reports "it never gave me any sentences" is describing this, and nothing
  // said so. A tap on the tab already shown is not a move and logs nothing.
  const selectTab = useCallback((next) => {
    if (tab === next) return;
    languageLog.programStep('tab', { corpus: corpusId, from: tab, to: next });
    setTab(next);
  }, [tab, corpusId]);

  /**
   * Save one attempt, then re-derive the day from the server. A failure is
   * surfaced, never swallowed: an unrecorded attempt that looks recorded is
   * how a learner loses a session's work without knowing.
   */
  const onComplete = useCallback(async ({ seq, rung, given, revealed, blob, method }) => {
    if (preview) {
      // The preview has no identity, grant, or mutable endpoint.  Completion
      // is a browser-only affordance so a teacher can experience the ladder
      // without manufacturing learner evidence or retaining a recording.
      setDay((current) => {
        if (!current) return current;
        const queue = current.queue.map((item) => (
          item.seq === seq && item.rung === rung ? { ...item, done: true } : item
        ));
        const done = queue.filter((item) => item.done).length;
        return { ...current, queue, summary: { total: queue.length, done } };
      });
      return { ok: true, preview: true };
    }
    if (saveInFlight.current) return { ok: false, status: 0 };
    saveInFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      let result;
      try {
        result = blob
          ? await languageApi.recording(userId, corpusId, seq, blob, capabilities, studyGrant)
          : await languageApi.log(userId, {
            corpus: corpusId,
            seq,
            rung,
            // A revealed answer is never sent as something the learner wrote.
            ...(revealed ? { revealed: true } : { given, ...(method ? { method } : {}) }),
          }, capabilities, studyGrant);
      } catch {
        result = { ok: false, status: 0 };
      }
      if (!result.ok) {
        languageLog.attemptError('record-failed', { corpus: corpusId, seq, rung, status: result.status });
        setSaveFailure({ seq, rung, signIn: result.status === 403 });
        return result;
      }
      languageLog.attempt('saved', { corpus: corpusId, seq, rung, ...(revealed ? { revealed: true } : {}) });
      await load();
      setSaveFailure(null);
      return result;
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }, [userId, corpusId, capabilities, studyGrant, load, preview, languageApi]);

  /**
   * A SPOKEN ANSWER to a typing rung. Audio up, a transcript back, and nothing
   * written down: the transcript lands in the learner's own field, where they
   * read and edit it before submitting through `onComplete` like any other
   * answer. See `TypedRung`'s SPEAK_WORD for why it stops there.
   *
   * The rung is handed a plain function rather than the api client and the
   * identity to go with it, for the same reason it is handed `onComplete`: a
   * rung that knew how to address the server would be a second place for the
   * grant, the corpus and the run id to be assembled, and they are assembled
   * exactly once, here.
   */
  const onTranscribe = useCallback(async (blob) => {
    const lang = entry?.response?.language;
    const { ok, status, data } = await languageApi.transcribe(
      userId, corpusId, entry.seq, lang, blob, capabilities, studyGrant,
    );
    if (!ok) return { ok: false, status };
    return { ok: true, transcript: data?.transcript ?? '', empty: data?.empty === true };
  }, [userId, corpusId, capabilities, studyGrant, entry, languageApi]);

  useEffect(() => setRollIssue(null), [userId, corpusId, day?.day]);
  useEffect(() => setReadingNewDay(false), [userId, corpusId]);

  const onRoll = useCallback(async () => {
    if (rollInFlight.current || saveInFlight.current) return;
    rollInFlight.current = true;
    setRolling(true);
    setRollIssue(null);
    try {
      const { ok, data } = await languageApi.roll(userId, corpusId, capabilities, studyGrant)
        .catch(() => ({ ok: false, data: null }));
      if (ok && data?.rolled) {
        setReadingNewDay(true);
        languageLog.pacing('rolled', { corpus: corpusId, day: data.day });
        await load();
        return;
      }
      const reason = data?.reason ?? (ok ? 'not-rolled' : 'request-failed');
      languageLog.pacingWarn('roll-refused', { corpus: corpusId, reason });
      setRollIssue({
        reason,
        message: reason === 'nothing-left' ? 'There are no more sentences ready to study.'
          : reason === 'not-started' ? 'Do one step first, then start the next day.'
            : 'Could not start the next day. Choose Start the next day to try again.',
      });
    } finally {
      rollInFlight.current = false;
      setRolling(false);
    }
  }, [userId, corpusId, capabilities, studyGrant, load, languageApi]);

  // The one pacing knob. `PacingControl` itself stays presentational and logs
  // nothing: a change is only real once the server has taken it, and only this
  // side of the call knows whether it did. From AND to — "the limit is 5" does
  // not tell you it used to be 25, and a limit quietly raised is the usual
  // explanation for a morning that suddenly became too long.
  const onPacing = useCallback(async (dailyLimit) => {
    if (pacingInFlight.current) return;
    pacingInFlight.current = true;
    setPendingPace(dailyLimit);
    setNotice(null);
    const from = day?.dailyLimit ?? null;
    try {
      const { ok, status } = await languageApi.pacing(userId, corpusId, dailyLimit, studyGrant)
        .catch(() => ({ ok: false, status: 0 }));
      if (ok) {
        languageLog.pacing('changed', { corpus: corpusId, dailyLimit, from });
        await load();
        return;
      }
      languageLog.pacingWarn('change-failed', { corpus: corpusId, dailyLimit, from, status });
      setNotice(from == null ? 'Could not save the pace.' : `Could not save the pace. It is still ${from} sentences per day.`);
    } finally {
      pacingInFlight.current = false;
      setPendingPace(null);
    }
  }, [userId, corpusId, studyGrant, load, day?.dailyLimit, languageApi]);

  // The shell's own keys, so the ladder can be climbed without touching the
  // glass: the up and down arrows walk the rungs (and the Review shelf below
  // them), and on the day-complete panel Space or Enter presses whichever
  // button is offered. The rungs handle their own keys; this never fires
  // over a focused control, and never while a rung has a sentence in hand.
  const climbable = useMemo(
    () => RUNG_ORDER.filter((rung) => groups.some((g) => g.rung === rung) && !(day?.missingCreditRungs ?? []).includes(rung)),
    [groups, day?.missingCreditRungs],
  );
  const stops = useMemo(() => (preview ? climbable : [...climbable, 'review']), [climbable, preview]);
  const summary = day?.summary || { total: 0, done: 0 };
  const settled = summary.done === summary.total;
  const allDone = summary.total > 0 && settled;
  const serverCompletedCourse = day?.courseComplete === true;
  const missingCreditRungs = settled && serverCompletedCourse ? [] : day?.missingCreditRungs ?? [];
  const blockedByDevice = settled && missingCreditRungs.length > 0;
  const sessionFinished = settled && !blockedByDevice;
  const exitHandler = onExit ?? onSignIn;
  const doneAction = sessionFinished && locked ? exitHandler : null;
  const leaveAction = blockedByDevice && locked && !preview ? onExit : null;
  const previewExit = preview && settled ? onExit : null;
  const noMoreSentences = rollIssue?.reason === 'nothing-left' || day?.rollover?.reason === 'nothing-left';
  const courseComplete = !preview && settled && !blockedByDevice
    && (day?.courseComplete ?? noMoreSentences);
  const hasNextDay = !preview && !noMoreSentences && !courseComplete;
  const nextDayAction = allDone && hasNextDay ? onRoll : null;
  const finishAction = doneAction ?? leaveAction ?? previewExit ?? nextDayAction;
  const rungId = useId();
  const completionRef = useRef(null);
  const entryHeadingRef = useRef(null);
  const dayHeadingRef = useRef(null);
  const modesRef = useRef(null);
  const rollTrigger = useRef(null);
  const startNextDay = (event) => {
    if (rollInFlight.current || saveInFlight.current) return;
    rollTrigger.current = event.currentTarget;
    if (!allDone) modesRef.current?.scrollIntoView?.({ block: 'nearest' });
    onRoll();
  };
  const reviewHeadingRef = useRef(null);
  const reviewButtonRef = useRef(null);
  const returningFromReview = useRef(false);
  useEffect(() => {
    if (tab === 'review') reviewHeadingRef.current?.focus();
    else if (returningFromReview.current) {
      returningFromReview.current = false;
      const button = reviewButtonRef.current;
      if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
    }
  }, [tab]);
  useEffect(() => {
    if (tab === 'study' && settled && document.activeElement === document.body) {
      completionRef.current?.focus({ preventScroll: true });
    }
  }, [courseComplete, settled, status, tab]);
  useEffect(() => {
    const button = rollTrigger.current;
    if (rolling || !button) return;
    rollTrigger.current = null;
    if (!button.isConnected && document.activeElement === document.body) {
      (entryHeadingRef.current ?? dayHeadingRef.current)?.focus();
    }
  }, [rolling]);
  useSchoolCommandListener((e) => {


      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target?.closest?.('button, input, select, textarea, a[href], [contenteditable="true"]')) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (stops.length < 2) return;
        const at = tab === 'review' ? stops.indexOf('review') : stops.indexOf(activeRung);
        const to = stops[(Math.max(at, 0) + (e.key === 'ArrowDown' ? 1 : stops.length - 1)) % stops.length];
        e.preventDefault();
        if (to === 'review') { selectTab('review'); return; }
        selectTab('study');
        if (to !== activeRung) {
          languageLog.rung('selected', { rung: to, from: activeRung, via: 'key' });
          setActiveRung(to);
        }
        return;
      }
      if (e.key === 'ArrowRight' && tab === 'study' && nextDayAction) {
        e.preventDefault();
        nextDayAction();
        return;
      }
      if ((e.key === ' ' || e.key === 'Enter') && tab === 'study' && finishAction) {
        e.preventDefault();
        finishAction();
      }

});


  const needsSignIn = !preview && (!userId || !corpusId || !studyGrant);
  const needsSet = preview && !corpusId;
  const retrying = status === 'retrying' && !needsSignIn && !needsSet;
  const loading = (status === 'loading' || retrying) && !needsSignIn && !needsSet;
  const failed = status === 'error' && !needsSignIn && !needsSet;
  if (needsSignIn || needsSet || loading || failed) {
    const expired = failed && !preview && [401, 403].includes(loadError);
    const needsLaunch = needsSignIn && Boolean(userId);
    const lessonLocked = failed && loadError === 423;
    const signInAction = (needsSignIn || expired) ? onSignIn : null;
    const leaveEntry = onExit && onExit !== signInAction ? onExit : null;
    const canRetry = failed && !expired && !lessonLocked;
    const retry = () => {
      setStatus('retrying');
      load();
    };
    const title = canRetry || retrying ? 'Today’s sentences'
      : loading ? 'Loading Sentence Ladder…'
      : expired ? 'Start a new Sentence Ladder session'
        : lessonLocked ? 'This lesson is locked'
          : needsSet ? 'Choose a course to preview'
            : needsLaunch ? 'Open Sentence Ladder from your day' : 'Sign in to study';
    const message = expired ? 'Type your code or scan your agenda again to continue.'
      : lessonLocked ? 'Check your day for the work you need to finish first.'
        : canRetry ? (readingNewDay ? 'The next day has started, but its sentences couldn’t load.' : 'Could not load today’s set.')
          : retrying ? 'Loading today’s sentences…'
          : needsLaunch ? 'Type your code or scan your agenda to start Sentence Ladder.'
            : needsSignIn ? 'Sign in so your work can be saved.' : null;
    return (
      <SchoolActivityFrame layout="focus" className="lang-program lang-program--entry">
        <section className="lang-entry" aria-label="Sentence Ladder">
          <div className="lang-entry__copy" role={failed ? 'alert' : loading ? 'status' : undefined}>
            <h2 ref={entryHeadingRef} tabIndex={-1}>{title}</h2>
            {message && <p>{message}</p>}
          </div>
          {(leaveEntry || signInAction || canRetry || retrying) && (
            <div className="lang-entry__actions">
              {(canRetry || retrying) && (
                <SubmitButton as={SchoolButton} type="button" density="compact" pending={retrying} onClick={retry}>
                  Try again
                </SubmitButton>
              )}
              {signInAction && (
                <SchoolButton density="compact" onClick={signInAction}>
                  {locked ? (expired ? 'Type your code again' : 'Type your code') : 'Sign in'}
                </SchoolButton>
              )}
              {leaveEntry && (
                <SchoolButton variant={lessonLocked || needsSet ? 'primary' : 'secondary'} density="compact" data-testid="selfservice-section-exit" onClick={leaveEntry}>
                  {needsSet ? 'Back to school' : lessonLocked ? 'Back to my day' : 'Leave for now'}
                </SchoolButton>
              )}
            </div>
          )}
        </section>
      </SchoolActivityFrame>
    );
  }

  const percent = summary.total ? Math.round((100 * summary.done) / summary.total) : 0;
  const saveIssue = entry && saveFailure?.seq === entry.seq && saveFailure.rung === entry.rung ? saveFailure : null;
  const noSteps = status === 'empty' || summary.total === 0;
  const missingCreditNeeds = day?.missingCreditNeeds ?? {};
  const learnerName = learnerLabel(userId);

  const heading = (
    <>
      <header className="lang-program__header">
        <div className="lang-program__identity">
          <h2 className="lang-program__day" ref={dayHeadingRef} tabIndex={-1}>{preview ? `${day?.corpus?.label ?? 'Sentence Ladder'}, day ${day?.day}` : `Day ${day?.day}`}</h2>
          {/* ONE statement of the day's progress, beside its name. It used to
              be three — this line, a "15 left" on the right, and a bar between
              them — and the ladder below now carries it per rung besides. */}
          {(!courseComplete || summary.total > 0) && (
            <p
              className="lang-program__steps"
              role="progressbar"
              aria-label={`${summary.done} of ${summary.total} session steps complete${blockedByDevice ? " on this device" : ""}`}
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              {preview ? 'Guest preview, nothing is saved · ' : ''}{summary.done} of {summary.total} {summary.total === 1 ? 'step' : 'steps'} complete{blockedByDevice ? ' on this device' : ''}
            </p>
          )}
        </div>
        <div className="lang-program__actions">
          {!preview && !locked && <PacingControl value={day?.dailyLimit} onChange={onPacing} pendingValue={pendingPace} />}
          {!locked && <DeviceSettings
            languages={languages}
            capabilities={capabilities}
            onToggleLanguage={toggleLanguage}
            onToggleMic={toggleMicrophone}
          />}
          {/* ANOTHER ROUND IS ALWAYS ONE TAP AWAY, once a step is done — on the
              kiosk too, with work outstanding too. Offering it only on the
              complete panel walled two children for days on practice passes
              that credit nothing (2026-09-14). The complete panel carries its
              own copy, so this one steps aside there. */}
          {hasNextDay && summary.done > 0 && !allDone && (
            <SchoolButton variant="plain" type="button" className="lang-btn lang-btn--quiet lang-program__roll-action"
              aria-disabled={rolling || undefined} aria-busy={rolling || undefined} disabled={!rolling && saving} onClick={startNextDay}>
              {rolling ? 'Starting…' : 'Start the next day'}
            </SchoolButton>
          )}
          {locked && onExit && !sessionFinished && !leaveAction && (
            <SchoolButton variant="plain"
              type="button"
              className="lang-btn lang-btn--quiet"
              data-testid="selfservice-section-exit"
              onClick={onExit}
            >
              {/* The set's own back mark, the same one the launch card uses, so
                  "out of here" is one picture across the School and not a word
                  in one place and a chevron in another. Decorative: the words
                  beside it are still the accessible name. */}
              <Icon name="back" className="lang-btn__glyph" />
              <span>Leave for now</span>
            </SchoolButton>
          )}
        </div>
      </header>

      {notice && <p className="lang-program__notice lang-program__notice--pacing" role="alert">{notice}</p>}
      {rollIssue && (!settled || tab !== 'study') && <p className="lang-program__notice" role="alert">{rollIssue.message}</p>}

    </>
  );

  const navigation = (
    <nav ref={modesRef} className="lang-ladder" aria-label="Session modes">
      {/* WHOSE LADDER THIS IS, at the top of the rail. A guest preview has
          no learner, so it gets no portrait rather than a placeholder one. */}
      {!preview && learnerName && (
        <div className="lang-ladder__who">
          <ProfileAvatar id={userId} name={learnerName} size={96} />
          <span className="lang-ladder__who-name">{learnerName}</span>
        </div>
      )}
      <ol className="lang-ladder__rungs">
        {/* Every rung the day has, in climbing order — including one this
            device cannot climb. The server's chain omits an unsupported
            rung, so it never has a group; drawing it anyway, dimmed, is
            what tells a child on the Portal that the ladder has a rung
            their device skips, rather than a banner shouting it. */}
        {RUNG_ORDER.filter((rung) => groups.some((g) => g.rung === rung) || missingCreditRungs.includes(rung)).map((rung) => {
          const g = groups.find((x) => x.rung === rung) ?? null;
          const label = RUNG_LABELS[rung] || rung;
          const blocked = missingCreditRungs.includes(rung);
          if (!g || blocked) {
            return (
              <li key={rung} className="lang-ladder__rung">
                <div className="lang-ladder__step is-blocked" role="button" aria-disabled="true" aria-label={label} aria-describedby={`${rungId}-${rung}`}>
                  {/* Keep the icon recognizable when the mode is unavailable. */}
                  <span className="lang-ladder__name">
                    <Icon name={`rung-${rung}`} className="lang-ladder__glyph" />
                    <span className="lang-ladder__label">{label}</span>
                  </span>
                  <span id={`${rungId}-${rung}`} className="lang-ladder__note">{needNote(missingCreditNeeds[rung])}</span>
                </div>
              </li>
            );
          }
          const done = g.items.filter((i) => i.done).length;
          const active = g.rung === activeRung && tab === 'study';
          return (
            <li key={rung} className="lang-ladder__rung">
              <SchoolButton variant="plain"
                type="button"
                className={`lang-ladder__step${active ? ' is-active' : ''}${done === g.items.length ? ' is-done' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  selectTab('study');
                  if (g.rung !== activeRung) {
                    languageLog.rung('selected', { rung: g.rung, from: activeRung });
                  }
                  setActiveRung(g.rung);
                }}
              >
                {/* Each rung wears its own mark: the four names are four
                    long words in the same weight, and on a panel read at
                    arm's length a child finds "the microphone one" far
                    faster than they read "Recording". */}
                <span className="lang-ladder__name">
                  <Icon name={`rung-${rung}`} className="lang-ladder__glyph" />
                  <span className="lang-ladder__label">{label}</span>
                </span>
                {/* The lit rung's next pip is the sentence in hand — held
                    still: a wall panel does not pulse. */}
                <ReadingPips
                  count={done}
                  target={g.items.length}
                  label={`${done} of ${g.items.length} ${label.toLowerCase()} sentences`}
                  className="lang-ladder__pips"
                  testId={`ladder-pips-${rung}`}
                  live={active && !allDone}
                  moving={false}
                  maxPips={LADDER_MAX_PIPS}
                />
              </SchoolButton>
            </li>
          );
        })}
      </ol>
      {!preview && (
        <SchoolButton ref={reviewButtonRef} variant="plain"
          type="button"
          className={`lang-ladder__review${tab === 'review' ? ' is-active' : ''}`}
          aria-pressed={tab === 'review'}
          onClick={() => selectTab('review')}
        >
          Review
        </SchoolButton>
      )}
    </nav>
  );

  return (
    <SchoolActivityFrame layout="split" header={heading} navigation={navigation}
      className={tab === 'review' ? 'lang-program lang-program--review'
        : allDone || noSteps ? 'lang-program lang-program--result'
          : 'lang-program lang-program--compact-rung'}>
      <main className="lang-program__body">
        {tab === 'review' && !preview && (
          <section className="lang-program__review" aria-label="Review sentences">
            <div className="lang-program__review-heading">
              <h2 ref={reviewHeadingRef} tabIndex={-1}>Review sentences</h2>
              <SchoolButton variant="secondary" density="compact" onClick={() => {
                returningFromReview.current = true;
                selectTab('study');
              }}>Back to study</SchoolButton>
            </div>
            <ReviewPanel userId={userId} corpusId={corpusId} studyGrant={studyGrant} currentDay={day?.day} />
          </section>
        )}

        {tab === 'study' && (allDone || noSteps) && (
          <section className="lang-program__complete" aria-label="Session result">
            {blockedByDevice ? (
              <div className="lang-program__completion-copy">
                <h2 ref={completionRef} tabIndex={-1}>Day {day?.day} still needs work</h2>
                <p role="status">Finish these modes on another device to complete Day {day?.day}.</p>
                <ul className="lang-program__remaining">
                  {missingCreditRungs.map((rung) => (
                    <li key={rung}>
                      <strong>{RUNG_LABELS[rung] || rung}</strong>
                      <span>{needNote(missingCreditNeeds[rung])}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : noSteps ? (
              <div className="lang-program__completion-copy" role="status">
                <h2 ref={completionRef} tabIndex={-1}>{courseComplete ? 'Course complete' : 'Nothing is due in this course today.'}</h2>
                {courseComplete && <p>Every sentence in this course is finished.</p>}
              </div>
            ) : (
              <div className="lang-program__completion-copy" role="status">
                <h2 ref={completionRef} tabIndex={-1}>{courseComplete ? 'Course complete' : preview ? 'Preview complete' : `Day ${day?.day} complete`}</h2>
                <p>{preview
                  ? 'Answers in this preview were only tried in this browser.'
                  : `${summary.total === 1 ? 'Your step is saved and counts' : `All ${summary.total} steps are saved and count`} toward today’s School progress.`}</p>
                {courseComplete && <p>Every sentence in this course is finished.</p>}
              </div>
            )}
            {!courseComplete && rollIssue?.reason === 'nothing-left' && <p role="status">{rollIssue.message}</p>}
            <div className="lang-program__completion-actions">
              {doneAction && <SchoolButton density="compact" onClick={doneAction}>Done</SchoolButton>}
              {previewExit && <SchoolButton density="compact" onClick={previewExit}>Back to school</SchoolButton>}
              {leaveAction && (
                <SchoolButton density="compact" data-testid="selfservice-section-exit" onClick={leaveAction}>Leave for now</SchoolButton>
              )}
              {nextDayAction && (
                <SchoolButton variant={doneAction || leaveAction ? 'secondary' : 'primary'}
                  density="compact" className="lang-program__roll-action" aria-disabled={rolling || undefined}
                  aria-busy={rolling || undefined} onClick={startNextDay}>
                  {rolling ? 'Starting…' : 'Start the next day'}
                </SchoolButton>
              )}
            </div>
            {rollIssue && rollIssue.reason !== 'nothing-left' && <p className="lang-program__roll-note" role="alert">{rollIssue.message}</p>}
            {nextDayAction && hasHardwareKeyboard && (
              <p className="lang-program__keys" aria-hidden="true" data-pending={rolling || undefined}>
                {leaveAction ? 'Enter: leave for now · →: start the next day' : doneAction ? 'Enter: done · →: start the next day' : 'Enter or →: start the next day'}
              </p>
            )}
          </section>
        )}

        {/* While the ladder is still filling up, a day is topped up with extra
            passes over its own new sentences. Say so: the same sentence
            arriving at three rungs in one sitting reads as a bug without it. */}
        {tab === 'study' && !allDone && entry?.practice && (
          <p className="lang-program__practice" role="status">Extra practice — this one doesn’t move up yet</p>
        )}
        {tab === 'study' && !allDone && entry && entry.rung === 'repetition' && (
          <RepetitionRung
            key={`${entry.rung}-${entry.seq}`}
            entry={entry} nextEntry={nextEntry} audioUrl={audioUrl}
            onComplete={onComplete} saving={saving} saveIssue={saveIssue}
            showShortcuts={hasHardwareKeyboard}
            onHold={() => setHeld({ rung: entry.rung, seq: entry.seq })}
            onAdvance={() => {
              setHeld(null);
              // `nextEntry` is the head of the queue while a sentence is held —
              // the one Next lands on. There may be none: the last sentence of
              // the day hands over to the complete panel, and nothing plays.
              if (nextEntry) setPlayOnArrival({ rung: nextEntry.rung, seq: nextEntry.seq });
            }}
            startOnArrival={playOnArrival?.rung === entry.rung && playOnArrival?.seq === entry.seq}
          />
        )}
        {tab === 'study' && !allDone && entry && (entry.rung === 'dictation' || entry.rung === 'interpretation') && (
          <TypedRung
            key={`${entry.rung}-${entry.seq}`}
            entry={entry} nextEntry={nextEntry} audioUrl={audioUrl}
            onComplete={onComplete} saving={saving} saveIssue={saveIssue}
            showShortcuts={hasHardwareKeyboard}
            /* THE THREE FACTS THAT DECIDE WHETHER A MICROPHONE IS DRAWN, and
               all three live here rather than in the rung. A preview has no
               identity or grant to spend; a device with no microphone cannot
               open one; and the ENTRY says whether this rung takes a spoken
               answer at all — the server folds `voiceAnswer` into that, so a
               deployment with no AI gateway marks every entry false and
               dictation is false even where it does have one. Any of them
               missing and the rung is handed nothing, so it draws no control at
               all — a dead button is worse than an absent one.

               Read off the entry rather than recombined here on purpose: which
               rungs may be spoken is the ladder's to say, and a second copy of
               that list on this side is exactly what drifts. */
            onTranscribe={!preview && entry.spokenAnswer && capabilities.microphone
              ? onTranscribe : null}
          />
        )}
        {tab === 'study' && !allDone && entry && entry.rung === 'recording' && (
          <RecordingRung
            key={`${entry.rung}-${entry.seq}`}
            entry={entry} audioUrl={audioUrl}
            cueUrl={day?.cues?.includes('record') ? languageApi.cueUrl('record') : null}
            onComplete={onComplete} saving={saving} saveIssue={saveIssue}
            onDisableMicrophone={toggleMicrophone}
            onDiscardSaveIssue={() => setSaveFailure(null)}
            showShortcuts={hasHardwareKeyboard}
            onPhase={(p) => { rungPhaseRef.current = p; }}
          />
        )}
      </main>
    </SchoolActivityFrame>
  );
}
