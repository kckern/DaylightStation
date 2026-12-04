import { useSchoolCommandListener } from '../../../portal/useSchoolCommands.js';
import { SchoolButton } from '../../../portal/SchoolButton.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import SaveNotice from './SaveNotice.jsx';
import { useSentenceAudio, clipsFor } from "../useSentenceAudio.js";
import { languageLog } from "../languageLog.js";
import { useHangulTyping } from "../../../ime/HangulTypingProvider.jsx";
import { columnsFor } from "./glyphStrip.js";
import { typeableText } from "../../../../portable/contracts/language/typeableText.mjs";
import GlyphStrip from "./GlyphStrip.jsx";
import Icon from "../../../home/icons/Icon.jsx";
import useVoiceCapture from "./useVoiceCapture.js";
import { matchParts } from "../textDiff.js";

/**
 * The two typing rungs, which are one component (design §5).
 *
 * `dictation` and `interpretation` differ only in which language the learner
 * types and whether the other language is shown as a hint — and BOTH of those
 * come from the server-resolved `entry.response.language`. Splitting them into
 * two components would mean two places to hardcode a language, which is
 * exactly what the role model exists to prevent.
 *
 *   dictation      — hear target, type target. Drawn as TWO COLUMN-ALIGNED
 *                    ROWS (`GlyphStrip`): the model above, the learner's answer
 *                    directly beneath, one grid column per syllable. In
 *                    enrollment-owned `copy` mode the model is shown one glyph
 *                    ahead; in listen mode it is not in the DOM at all.
 *   interpretation — hear target, type source. The target text is shown whole
 *                    and the field stays visible: the task is rendering
 *                    meaning, not tracing a script, so there is nothing to
 *                    align column by column and an English answer aligned
 *                    character by character would just leak its length.
 *
 * WHY THE FIELD IS OFFSCREEN ON THE DICTATION RUNG. The strip's lower row IS
 * the field's rendering — a second, differently-sized copy of the same text
 * directly under it was the old stack's worst moment, because the two type
 * scales had to be kept in sync by hand and never were. The input stays a real,
 * focused, selectable element (see `.is-offscreen`): the in-page IME reads
 * `selectionStart` on every keystroke, so `display:none` / `visibility:hidden`
 * would strand every half-composed syllable.
 *
 * F8 replays the clip. A learner
 * mid-word should not have to leave the field to hear the sentence again. The
 * shortcut is written ON the play control rather than in a hint line of its
 * own — one line of screen, and it says what the control does.
 *
 * The audio used to LOOP until submit, starting on the first keystroke. A
 * learner typing one Hangul syllable at a time was hammered by the same
 * sentence with nothing on screen that could stop it. The clip now plays once
 * on arrival, a Stop sits beside Play the whole time it sounds, and a silence
 * long enough to mean "stuck" earns exactly one replay.
 */

/**
 * How long the field may sit untouched before the sentence is offered again.
 * A prop with a named default rather than a bare number, because this is the
 * kind of value that ends up differing per learner — a later change threads it
 * from the enrollment YAML through this same seam. Zero disables the replay.
 */
export const DEFAULT_IDLE_REPLAY_MS = 30_000;

/**
 * How long a refused keystroke is drawn for.
 *
 * A SILENT REFUSAL READS AS A BROKEN KEYBOARD. Copy mode's gate consumes a key
 * that would stop the syllable in flight being a prefix of the one being
 * traced, and consuming it means nothing on screen moves — so without this the
 * child's answer to "my typing stopped working" is to press harder. Long enough
 * to see at arm's length on a 10" panel, short enough not to sit in the way of
 * the next key.
 */
export const REFUSAL_FLASH_MS = 180;

/**
 * PRESS TO PEEK, TYPE TO HIDE — and no third mode to go with it.
 *
 * Copy mode is a beginner's scaffold. An intermediate should be LISTENING and
 * typing what they heard, not reading and transcribing; pure blind dictation
 * with nothing to fall back on is too harsh. So the whole sentence can be
 * asked for, with the learner's own position marked, and the next keystroke
 * takes it away again: look, hold a chunk in your head, type it from memory.
 * You cannot read and type at the same time, which is the point.
 *
 * This COLLAPSES the tiers rather than adding one — beginner is `copy`,
 * intermediate and advanced are both `listen` and differ only in how often
 * they peek, which is recorded anyway. One fewer knob for nobody to remember
 * to change as a child improves.
 *
 * F1, and deliberately NOT Escape: `screens/portal.yml` binds `actions.escape`
 * to `reload` when the screen is idle, so a stuck child pressing it would
 * reload the kiosk out from under themselves. F8 already plays, Space is a
 * space (a Korean sentence has them), and the arrows are the caret and end a
 * composition session on purpose. F1 reads as "help" and was unclaimed — and
 * it is paired with a visible button, because the Portal is a touch panel and
 * a child cannot press a key that is not on it.
 *
 * NO CAP, deliberately. Self-hiding does not prevent glyph-by-glyph copying: a
 * child can peek, type one glyph, peek again. What discourages that is that
 * each peek shows the WHOLE sentence, so taking one glyph out of it is
 * obviously uneconomic — plus the peek count sitting in the evidence log. A
 * hard cap would fire mid-sentence and strand a stuck child, which is the
 * failure this whole design keeps stepping around.
 */
const PEEK_KEY = 'F1';

/**
 * A HINT IS PARTIAL. A REVEAL IS THE ANSWER. They are not the same affordance
 * wearing two labels, and the name is the whole of the distinction.
 *
 * On DICTATION the withheld thing is the Korean, and the peek above shows it:
 * the learner has still got to type it, in Hangul, from memory of what they
 * just read — which is the skill the rung is drilling. A peek is help.
 *
 * On INTERPRETATION the withheld thing is the ENGLISH, and the English IS the
 * answer. Showing it leaves nothing but transcription; playing the English
 * clip leaves exactly the same nothing. So there is no peek on this rung —
 * there is a REVEAL, it ends the exercise for that sentence, and it is
 * recorded as a reveal rather than as an attempt the learner got right.
 * Without that split the record would say a child interpreted 4,143 sentences
 * when they pressed a button 4,143 times.
 *
 * THE HINT HALF IS NOT BUILT, ON PURPOSE. The partial help for this rung is
 * one word's meaning — a gloss — and glosses are tabled (their plan was
 * dropped on 2026-09-25; no gloss data exists). A Hint button with no gloss
 * behind it is a dead control, and a child who presses a dead button concludes
 * the screen is broken and stops trusting the rest of it. So: no Hint, not
 * even disabled, until there is something for it to say.
 *
 * NO KEYBOARD SHORTCUT, unlike the peek — and unlike the peek, deliberately
 * one-way. A key that ends the exercise is a key that ends it by accident, and
 * an "un-reveal" would let a child read the answer, put it away, and type it
 * back as their own, which is precisely the record this split exists to
 * protect. It costs a deliberate tap, and after it the field is gone.
 */
const REVEAL_WORD = 'Show answer';

/**
 * SPEAKING THE ANSWER — interpretation only, and it is an INPUT METHOD, not a
 * different kind of answer.
 *
 * The rung asks what a sentence means. A learner who understands it perfectly
 * can still be defeated by an English keyboard, and the record then measures
 * typing rather than comprehension — which is the one thing this rung exists
 * to measure. So they can say it instead: the mic opens, the take goes for
 * recognition, and the transcript arrives IN THE FIELD.
 *
 * IN THE FIELD, UNSUBMITTED, and that is the whole design. A transcript sent
 * straight off would make every mistranscription the learner's mistake, marked
 * down for a word they said correctly and never told why. Landing it in the
 * field costs one extra tap and makes the machine's guess something they can
 * see and correct — which is also the only way they ever find out it guessed.
 *
 * NOT ON DICTATION, and not because it would be hard. Dictation's task IS
 * entering the Korean script; a learner who could say the sentence instead
 * would be handing in a recording of the one skill being drilled.
 *
 * IT REPLACES THE FIELD rather than appending. What is usually sitting there
 * is an abandoned half-attempt, and splicing a spoken sentence onto it makes a
 * sentence nobody said. The control's caption turns over to say so before the
 * learner presses it, for the same reason "Play" becomes "Play again".
 */
const SPEAK_WORD = 'Say the answer';
const SPEAK_STOP_WORD = 'Stop speaking';

/**
 * How long a spoken answer may run before the mic closes itself.
 *
 * A child who walks away mid-take would otherwise hold the microphone open
 * until the rung unmounted, with the OS recording indicator lit on a panel in
 * their room. Long enough for any sentence in the corpus said slowly, twice.
 */
export const MAX_SPEAK_MS = 20_000;

/**
 * The shortest take worth sending. A tap on the control and a second tap to
 * stop it (found live 2026-09-14: 117ms) holds no answer, and the provider
 * refuses it outright. It is answered here, on the device, as "too quick".
 */
export const MIN_SPEAK_MS = 700;

/** Start or stop a spoken answer from the keyboard. F1 is the peek, F6 the IME. */
const SPEAK_KEY = 'F2';

/** Keep the action visible when a shortcut or a status accompanies it. */
function QuietButton({ icon, word, caption, onClick, disabled, className }) {
  return (
    <SchoolButton variant="secondary" density="compact" aria-label={word} onClick={onClick} disabled={disabled} className={className}>
      {icon && <Icon name={icon} className="lang-rung__control-icon" />}
      <span>{word}</span>
      {caption && caption !== word && (
        <span className="lang-rung__utility-note" aria-hidden="true">
          {caption}
        </span>
      )}
    </SchoolButton>
  );
}

function revealSubmit(submit) {
  const pane = submit?.closest('.school-activity__content');
  if (!pane) return;
  const bottom = pane.getBoundingClientRect().top + pane.clientHeight;
  const overflow = submit.getBoundingClientRect().bottom + 4 - bottom;
  if (overflow > 0) pane.scrollTop += overflow;
}

export default function TypedRung({
  entry, audioUrl, nextEntry, onComplete, saving, saveIssue, showShortcuts = false,
  idleReplayMs = DEFAULT_IDLE_REPLAY_MS,
  /**
   * Turn a spoken take into text: `(blob) => Promise<{ok, transcript, empty}>`.
   *
   * ABSENT means the control is not drawn at all, and the program decides that
   * — it is the only thing that knows whether this device has a microphone,
   * and the day's entry says whether THIS rung takes a spoken answer at all
   * (`entry.spokenAnswer`, which already folds in whether the server can
   * transcribe). Dictation never does: speaking the Korean back is the
   * repetition rung, and this rung exists to practise the script. A control that
   * cannot ever work is a dead control, and a child who presses a dead button
   * concludes the screen is broken and stops trusting the rest of it; the same
   * reasoning keeps Hint off this rung until glosses exist.
   */
  onTranscribe = null,
  /** See MIN_SPEAK_MS. A prop so tests can speak in zero milliseconds. */
  minSpeakMs = MIN_SPEAK_MS,
}) {
  const [value, setValue] = useState('');
  /**
   * What the IME says is SETTLED and what is still in flight.
   *
   * Never `value`. In 두벌식 a consonant is genuinely ambiguous until the next
   * vowel lands: typing 오늘 leaves the field reading 온 after ㄴ, and only the
   * next vowel decides whether that ㄴ closed 오 or opened 늘. A strip fed the
   * field value calls column 0 settled-and-WRONG at that moment, reddens it and
   * jumps the caret on — then undoes itself a keystroke later. The glyph the
   * child is in the middle of typing disappears out from under them.
   * `compositionState` is the seam that makes that impossible.
   */
  const [typed, setTyped] = useState({ committed: '', pending: '' });
  const [played, setPlayed] = useState(false);
  // Sticky, unlike `saving`: the answer is in, so nothing may start sounding
  // while the program works out which rung comes next.
  const [submitted, setSubmitted] = useState(false);
  /**
   * CHECK YOUR WORK (owner ruling 2026-09-23). On interpretation, Enter or
   * Submit does not hand the answer in straight away: it FREEZES it and shows
   * the answer beside it — typed or spoken, right or wrong — so the learner
   * sees how close they got. The next Space/Enter/Continue commits exactly
   * what they wrote. `{given, inputMode}` or null.
   *
   * The field goes away on check, as it does on a reveal: with the answer on
   * screen, an editable field would let it be typed back in as theirs.
   * "Show answer" stays the give-up — no attempt, recorded as shown.
   */
  const [checked, setChecked] = useState(null);
  /** Set synchronously on commit: a focused Continue's own Enter and the
   *  panel's key handler can both fire in one tick, before state re-renders. */
  const committedRef = useRef(false);
  // Stop means QUIET, not "quiet for thirty seconds". A learner who silences
  // the sentence has told us the audio is in their way; bringing it back on a
  // timer would re-impose exactly the thing they just refused, which is the
  // loop again in slower clothes. Cleared by any explicit ask — F8, or the
  // Play button — so resuming costs one key and never needs explaining.
  const [hushed, setHushed] = useState(false);
  /**
   * A refused keystroke, drawn. Two pieces of state for one flash:
   *   `refusing`  whether the class is on right now
   *   `refusals`  how many there have EVER been, which keys the strip
   *
   * The counter exists because the flash is a CSS transition, and a transition
   * only runs when the property it watches actually changes. A second refusal
   * inside the window of the first would leave the column sitting still —
   * precisely the "nothing happened" this flash exists to prevent. Keying the
   * strip on the counter remounts it from rest, so every refusal moves.
   */
  const [refusing, setRefusing] = useState(false);
  const [refusals, setRefusals] = useState(0);
  // The whole of the peek: one boolean, cleared by the next keystroke. See
  // PEEK_KEY above for why it is not a third dictation mode.
  const [peeking, setPeeking] = useState(false);
  // The reveal, and it only ever goes one way. See REVEAL_WORD above.
  const [revealed, setRevealed] = useState(false);
  const [speaking, setSpeaking] = useState('idle');
  const [speakNote, setSpeakNote] = useState(null);
  const speechBusy = useRef(false);
  const inputRevision = useRef(0);
  const speechRevision = useRef(0);
  /**
   * Whether what is in the field came from the learner's voice.
   *
   * Cleared the moment the field is emptied: a transcript deleted and retyped
   * from scratch is theirs from the keys, and calling that spoken would be a
   * fact nobody established. An EDIT of a transcript stays spoken — the answer
   * came from speech and was then corrected, which is exactly what the extra
   * tap is for.
   */
  const [spokenFrom, setSpokenFrom] = useState(null);
  const inputRef = useRef(null);
  const speechActionsRef = useRef(null);
  // The one control left standing after a reveal takes the focus the field
  // gives up, so a learner on a bonded keyboard can still press Enter rather
  // than being stranded with focus on a removed element.
  const commitRef = useRef(null);
  const hushedRef = useRef(false);
  hushedRef.current = hushed;

  const { compositionState, setTypingOracle } = useHangulTyping();
  const { playSequence, preload, stop, playing, blocked } = useSentenceAudio();

  const responseLang = entry.response?.language;
  const promptLang = entry.prompt?.[0]?.language;
  const isDictation = entry.rung === 'dictation';
  const isCopying = isDictation && entry.copyPrompt === true;
  // What can actually be typed: ♂/♀ speaker markers and other characters no key
  // produces are skipped, so the strip, the copy-mode gate and the glyph-paced
  // replay all line up on the same columns (`typeableText`).
  const targetText = typeableText(entry.text?.[promptLang] ?? '');
  const copyIncomplete = isCopying && targetText !== '' && value.trim().normalize() !== targetText.trim().normalize();

  /**
   * How much of the model the strip is allowed to draw. Copy mode traces a
   * visible sentence; listen mode must not have it in the DOM at all, or the
   * drill is a reading exercise for anyone who can reach devtools — except
   * while the learner is holding a peek open, which is 'all': every column at
   * once, the live one marked, the rest ghosted. Threaded as a value rather
   * than inlined, which is why the peek is one line here and nothing at all in
   * `glyphStrip.js`.
   */
  const reveal = isCopying ? 'model' : (peeking ? 'all' : 'none');
  // Copy mode already shows the sentence, and the interpretation rung shows its
  // target whole — there is nothing for either to peek at.
  const canPeek = isDictation && !isCopying;
  /**
   * What the reveal would show: the text in the language the learner is being
   * asked to produce. Guarded on the text actually existing, because a corpus
   * row missing its English would otherwise draw a control that shows a blank
   * — which reads as the reveal being broken rather than the data being thin.
   */
  const answerText = entry.text?.[responseLang] ?? '';
  /**
   * THE MEANING, shown on dictation for reinforcement: the language the learner
   * is NOT typing. Never on interpretation, where the meaning IS the answer.
   */
  const meaningLang = isDictation
    ? Object.keys(entry.text || {}).find((language) => language !== responseLang) ?? null
    : null;
  const meaningText = meaningLang ? entry.text?.[meaningLang] ?? '' : '';
  // Dictation has the peek; interpretation has this. Never both on one rung:
  // on dictation the model is help, on interpretation it is the answer.
  const canReveal = !isDictation && answerText !== '' && !revealed && !checked;
  // See SPEAK_WORD. Interpretation only, and only where something can actually
  // listen — after a reveal there is nothing left to answer, by voice or
  // otherwise.
  const canSpeak = !isDictation && typeof onTranscribe === 'function' && !revealed && !checked;

  /**
   * THE COPY-MODE GATE, wired up.
   *
   * The IME half has shipped for a while (`ime/syllable.js`, and `handleKey`'s
   * optional third argument); nothing reached it until this. Copy mode is a
   * worksheet with the shape printed on it: a key that would stop the syllable
   * in flight being a prefix of the one being traced does not land, and the
   * column says so.
   *
   * ⚠ COPY MODE ONLY, and the effect bails before it registers anything in
   * listen mode. The program knows the target in BOTH modes — that is exactly
   * the trap. Gating listen mode would refuse a keystroke the learner genuinely
   * meant: a child who misheard 오늘 as 온… would be steered into the right
   * answer with nothing on screen saying so, and the record would then claim
   * they heard it correctly. A drill that looks like it is working while
   * measuring nothing is worse than one that is visibly broken.
   *
   * The target is read through a ref so a re-render mid-sentence does not
   * re-register the oracle, and the element is passed with it so the provider
   * can refuse to apply it to any other field in School.
   */
  const targetRef = useRef(targetText);
  targetRef.current = targetText;
  const refusalTimer = useRef(null);

  const flashRefusal = useCallback((jamo) => {
    languageLog.rung('refused', { rung: entry.rung, seq: entry.seq, jamo });
    setRefusals((n) => n + 1);
    setRefusing(true);
    window.clearTimeout(refusalTimer.current);
    refusalTimer.current = window.setTimeout(() => setRefusing(false), REFUSAL_FLASH_MS);
  }, [entry.rung, entry.seq]);

  useEffect(() => () => window.clearTimeout(refusalTimer.current), []);

  useEffect(() => {
    if (!isCopying) return undefined;
    const el = inputRef.current;
    if (!el) return undefined;
    const oracle = {
      /**
       * The one syllable being traced right now, or null for "no opinion".
       *
       * Indexed by how much has SETTLED — the same seam the strip reads, and
       * the only one that survives a space: a space is not a traceable target,
       * so the gate stands down for that keystroke, the space lands as itself,
       * and the next syllable lines up again on the far side of it.
       */
      currentTarget: () => Array.from(targetRef.current)[
        Array.from(compositionState(el).committed).length
      ] ?? null,
      onRefused: flashRefusal,
    };
    setTypingOracle(el, oracle);
    return () => setTypingOracle(null, null);
  }, [isCopying, compositionState, setTypingOracle, flashRefusal]);

  const columns = useMemo(
    () => columnsFor({
      target: targetText, committed: typed.committed, pending: typed.pending, reveal,
    }),
    [targetText, typed.committed, typed.pending, reveal],
  );

  // NOTE: do NOT reset `value`/`played` here. This component is remounted per
  // entry via `key={rung-seq}` (in SentenceLadderProgram), so each entry already
  // starts with fresh state. A `setValue('')` in this effect is not only
  // redundant — it RACES: the parent's caps/day load cascade can defer this
  // passive effect until after the learner has begun typing, and it then wipes
  // their input. Keep only the per-entry enter log and the audio-stop cleanup.
  useEffect(() => {
    languageLog.rung('enter', { rung: entry.rung, seq: entry.seq });
    // Keep the focused answer and its submit action together in the scrolling
    // exercise pane. Dictation uses a hidden input and does not need the reveal.
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    if (!isDictation) revealSubmit(commitRef.current);
    return () => stop();
  }, [entry.seq, entry.rung, isDictation, stop]);

  useEffect(() => {
    if (!nextEntry) return;
    preload((nextEntry.prompt || []).map((p) => audioUrl(nextEntry.seq, p.language)));
  }, [nextEntry, audioUrl, preload]);

  const play = useCallback(({ refocus = true } = {}) => {
    if (speechBusy.current) return;
    setPlayed(true);
    // Asking for the sentence is what un-hushes it.
    setHushed(false);
    // Emphatically NOT `{ loop: true }`. Repeating until submit turned support
    // into a siren for anyone typing slowly, and there was no control on the
    // rung that could stop it. One pass; Play again, F8, or the idle replay
    // brings it back when the learner wants it.
    playSequence(clipsFor(entry, audioUrl), { loop: false });
    if (refocus) window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [entry, audioUrl, playSequence]);

  // The sentence plays because the learner ARRIVED, not because they started
  // typing. Starting it from the first keystroke meant the audio began at the
  // moment their attention was already on the keys — and then never stopped.
  // Once per mount, and the component is keyed per entry, so the ref is per
  // sentence. Deliberately a separate effect from the enter/cleanup one above,
  // whose warning about resetting state still stands.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    play();
  }, [play]);

  /**
   * GLYPH-PACED AUDIO. The sentence is paced by the learner's own progress: a
   * syllable that settles in the right column replays the clip, so the model
   * arrives at the speed they are actually working and doubles as the "yes,
   * that one" they would otherwise have to wait until Submit for.
   *
   * COPY MODE ONLY, and that restriction is the whole point. In listen mode
   * the model is hidden deliberately; a clip that fires exactly when the
   * learner is right TELLS them they are right, which is the entire exercise.
   * A drill that looks like it is working while measuring nothing is the
   * failure this screen keeps circling back to.
   */
  const settledCount = useRef(0);
  useEffect(() => {
    const settled = Array.from(typed.committed);
    const before = settledCount.current;
    // Updated on every path, including listen mode and backspace, so the
    // "grew" comparison is never measured against a stale high-water mark.
    settledCount.current = settled.length;
    if (!isCopying || settled.length <= before) return;
    const want = Array.from(targetText);
    const at = settled.length - 1;
    if (settled[at] !== want[at]) return;
    // Stop still means quiet. A learner who silenced the sentence did not ask
    // for it back by typing correctly, and re-imposing it here would be the
    // loop returning through a side door.
    if (hushedRef.current) return;
    languageLog.rung('glyph-replay', { rung: entry.rung, seq: entry.seq, at });
    play();
  }, [typed.committed, isCopying, targetText, play, entry.rung, entry.seq]);

  const stopPlayback = useCallback(() => {
    languageLog.rung('stopped', { rung: entry.rung, seq: entry.seq });
    setHushed(true);
    stop();
    inputRef.current?.focus();
  }, [stop, entry.rung, entry.seq]);

  /** Hear the meaning once, on request — Shift+F8, or a tap on the line. */
  const hearMeaning = useCallback(({ refocus = true } = {}) => {
    if (!meaningLang || speechBusy.current) return;
    setHushed(false);
    languageLog.rung('hear', { rung: entry.rung, seq: entry.seq, language: meaningLang });
    playSequence([{ url: audioUrl(entry.seq, meaningLang), language: meaningLang }], { loop: false });
    if (refocus) window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [meaningLang, entry.rung, entry.seq, audioUrl, playSequence]);

  /**
   * Show the sentence, or put it away again.
   *
   * Logged on the REVEAL edge only, and through the same rung category as
   * everything else on this screen, so the peek count for a sentence is in the
   * evidence log beside the attempt it belongs to. That count is what tells a
   * grown-up whether a child is ready for the rung — which is the only reason
   * this needs no cap.
   */
  const togglePeek = useCallback(() => {
    const next = !peeking;
    setPeeking(next);
    if (next) {
      languageLog.rung('peek', {
        rung: entry.rung, seq: entry.seq, at: Array.from(typed.committed).length,
      });
    }
    // Back to the keys: a peek taken with the button leaves focus on it, and
    // the next keystroke — the one that is supposed to take the peek away —
    // would go nowhere.
    inputRef.current?.focus();
  }, [peeking, typed.committed, entry.rung, entry.seq]);

  /**
   * Show the answer, and end the exercise for this sentence.
   *
   * BOTH FORMS AT ONCE — the text on screen and the clip in the learner's ear
   * — because they are one surrender, not two. Split into "Show" and "Hear"
   * they would read as two different kinds of help, a child who took one would
   * reasonably take the other, and the log would carry two rows for one
   * sentence nobody answered. Having given the answer away, the most useful
   * thing left to do with it is teach it, which is what hearing it does.
   *
   * Nothing is written down here. The record is made when the learner presses
   * Continue, through the same `onComplete` an answer goes through — one
   * commit point per sentence, so a reveal cannot land twice and cannot land
   * without the learner having seen what they asked for.
   */
  const doReveal = useCallback(() => {
    if (speechBusy.current) return;
    setRevealed(true);
    setPeeking(false);
    languageLog.rung('reveal', {
      rung: entry.rung, seq: entry.seq, typed: Array.from(value).length,
    });
    // THE GIVE-UP, as its own event beside `checked`: an answer shown with no
    // attempt. The reveal has no key, so it is always a tap.
    languageLog.interpretation('gave-up', { seq: entry.seq, via: 'touch', typed: Array.from(value).length });
    // Asking for the answer un-hushes, exactly as asking for the prompt does.
    setHushed(false);
    playSequence([{ url: audioUrl(entry.seq, responseLang) }], { loop: false });
    window.setTimeout(() => commitRef.current?.focus?.({ preventScroll: true }), 0);
  }, [entry.rung, entry.seq, value, audioUrl, responseLang, playSequence]);

  /**
   * THE SPOKEN ANSWER, end to end. See SPEAK_WORD for why it exists and why
   * the transcript stops in the field.
   *
   * Nothing about the expected answer is sent or could be: the take goes up as
   * audio and the language the learner is answering in, and the server's route
   * never reads the corpus. That is not a courtesy — a recogniser told what it
   * is expecting hears that sentence whatever the child said, and the rung
   * would then measure nothing while looking perfect.
   */
  const speakTimer = useRef(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.clearTimeout(speakTimer.current);
    };
  }, []);

  const onTake = useCallback(async ({ blob, durationMs }) => {
    window.clearTimeout(speakTimer.current);
    languageLog.capture('speak-stop', {
      rung: entry.rung, seq: entry.seq, bytes: blob?.size ?? 0, durationMs,
    });
    if (durationMs < minSpeakMs) {
      // Not sent: nothing was said, and the provider would refuse it anyway.
      setSpeaking('idle');
      speechBusy.current = false;
      languageLog.capture('speak-too-short', { rung: entry.rung, seq: entry.seq, durationMs });
      setSpeakNote({
        title: 'That was too quick',
        detail: 'Say the whole answer before stopping, or type it instead.',
      });
      return;
    }
    setSpeaking('sending');
    let result;
    try { result = await onTranscribe?.(blob); }
    catch { result = { ok: false, status: 0 }; }
    if (!alive.current) return;
    speechBusy.current = false;
    setSpeaking('idle');

    if (inputRevision.current !== speechRevision.current) {
      setSpeakNote({ title: 'Kept your typing', detail: 'You edited your answer while speaking or waiting.', kind: 'status' });
      return;
    }

    if (!result?.ok) {
      languageLog.captureError('transcribe-failed', {
        rung: entry.rung, seq: entry.seq, status: result?.status ?? null,
      });
      // NOT A DEAD END. The field is still there and still the way through, so
      // the note says both things a stuck child needs: it can be tried again,
      // and it does not have to be.
      setSpeakNote({ title: 'Couldn’t write down your answer', detail: 'Say the answer again or type it instead.' });
      return;
    }
    const transcript = String(result.transcript ?? '').trim();
    if (result.empty || !transcript) {
      languageLog.capture('speak-unheard', { rung: entry.rung, seq: entry.seq });
      // Their own typing is untouched. A mic that heard nothing is no reason
      // to throw away what they had already written.
      setSpeakNote({ title: 'We didn’t hear that', detail: 'Say the answer again or type it instead.' });
      return;
    }

    setSpeakNote(null);
    // Lengths, never the words: the transcript is a child's voice written
    // down, and the log store is a searchable index that outlives the audio.
    languageLog.rung('spoke', {
      rung: entry.rung, seq: entry.seq, chars: transcript.length, replaced: value.length,
    });
    setValue(transcript);
    setSpokenFrom(transcript);
    setPeeking(false);
    // Back to the keys with the caret at the end, so the first correction is
    // the first keystroke rather than a tap to get there.
    window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange?.(transcript.length, transcript.length);
    }, 0);
  }, [entry.rung, entry.seq, onTranscribe, value.length, minSpeakMs]);

  const onSpeakDenied = useCallback((err) => {
    languageLog.captureError('speak-denied', {
      rung: entry.rung, seq: entry.seq, error: err?.message,
    });
    setSpeaking('idle');
    speechBusy.current = false;
    // PRESENT-AND-EXPLAINING, unlike a device with no microphone at all, where
    // the control is never drawn. The device said it had one, so the control
    // was honestly offered and the failure is a permission a second try may
    // yet get — and typing is still right there either way.
    setSpeakNote({
      title: err?.name === 'NotAllowedError' ? 'Microphone access is blocked' : 'Couldn’t open the microphone',
      detail: err?.name === 'NotAllowedError' ? 'Allow microphone access in the browser, or type your answer.'
        : 'Check the microphone and try again, or type your answer.',
      retainedDetail: err?.name === 'NotAllowedError' ? 'Submit what you typed, or allow microphone access to try speaking again.' : null,
    });
  }, [entry.rung, entry.seq]);

  const { start: startSpeaking, stop: stopSpeaking, cancel: cancelSpeaking } = useVoiceCapture({
    onTake, onDenied: onSpeakDenied,
  });

  /** Throw a take in progress away, unsent — so nothing sounds into an open mic. */
  const abandonSpeaking = useCallback(() => {
    window.clearTimeout(speakTimer.current);
    cancelSpeaking();
    speechBusy.current = false;
    setSpeaking('idle');
    languageLog.capture('speak-cancelled', { rung: entry.rung, seq: entry.seq });
  }, [cancelSpeaking, entry.rung, entry.seq]);

  const speak = useCallback(async () => {
    if (speechBusy.current) return;
    speechBusy.current = true;
    speechRevision.current = inputRevision.current;
    setSpeakNote(null);
    setSpeaking('opening');
    // Nothing may be sounding into an open microphone. The prompt playing over
    // the take is the one way to get the model to transcribe the sentence back
    // at us rather than the child.
    stop();
    setHushed(true);
    if (!await startSpeaking()) return;
    setSpeaking('recording');
    languageLog.rung('speak-start', { rung: entry.rung, seq: entry.seq });
    // The mic closes itself eventually — see MAX_SPEAK_MS.
    speakTimer.current = window.setTimeout(() => {
      languageLog.capture('speak-capped', { rung: entry.rung, seq: entry.seq, afterMs: MAX_SPEAK_MS });
      stopSpeaking();
    }, MAX_SPEAK_MS);
  }, [entry.rung, entry.seq, startSpeaking, stopSpeaking, stop]);

  // Going quiet is what a stuck learner looks like, and hearing the sentence
  // again is what the loop was reaching for before it became a siren. So:
  // exactly one replay after a silence. Keyed on `value`, so every keystroke
  // restarts the wait; on `playing`, so it never talks over itself; dead once
  // the attempt is in. A non-finite or non-positive interval turns it off.
  useEffect(() => {
    if (!Number.isFinite(idleReplayMs) || idleReplayMs <= 0) return undefined;
    // `revealed` counts as done here: the exercise is over, and a sentence
    // that starts offering itself again over the answer is talking to nobody.
    if (playing || submitted || saving || revealed || checked) return undefined;
    // Nor while the learner is speaking, or waiting to hear what was heard.
    if (speaking !== 'idle') return undefined;
    // Silenced on purpose. See `hushed`.
    if (hushed) return undefined;
    // A kiosk that has not been touched yet fails the autoplay gate, and a
    // rejected play cannot un-reject itself. Retrying on a timer would be
    // inaudible and would beat a `play-blocked` warn into the log store every
    // interval, forever. The notice on screen asks for the tap instead.
    if (blocked) return undefined;

    const timer = window.setTimeout(() => {
      languageLog.rung('idle-replay', { rung: entry.rung, seq: entry.seq, afterMs: idleReplayMs });
      play();
    }, idleReplayMs);
    return () => window.clearTimeout(timer);
  }, [idleReplayMs, playing, submitted, saving, blocked, hushed, revealed, checked, speaking, value, play, entry.rung, entry.seq]);

  const submit = useCallback((via = 'touch') => {
    if (saving || copyIncomplete || committedRef.current || speechBusy.current) return;
    const save = async (attempt) => {
      const result = await onComplete(attempt);
      if (result?.ok === false) {
        committedRef.current = false;
        setSubmitted(false);
      }
    };
    /**
     * TWO ROWS, ONE BUTTON. A revealed sentence is committed through the same
     * path as an answered one — same guard against a double press, same stop,
     * same `onComplete` — and differs in exactly one field: it carries
     * `revealed` INSTEAD OF `given`, never as well as. Whatever the learner had
     * typed before they gave up is not what they produced, and the answer now
     * sitting on screen is the one string that must never be recorded as
     * theirs. See `LanguageStudyService#recordAttempt`, which drops the
     * accuracy on its side for the same reason.
     */
    if (revealed) {
      committedRef.current = true;
      setSubmitted(true);
      stop();
      languageLog.rung('complete', { rung: entry.rung, seq: entry.seq, revealed: true });
      void save({ seq: entry.seq, rung: entry.rung, revealed: true });
      return;
    }
    // CHECK FIRST, on interpretation: freeze the answer, show the model beside
    // it, and wait for the learner to go on. Dictation commits as before.
    if (!isDictation && !checked) {
      if (!value.trim()) return;
      const inputMode = spokenFrom ? 'voice' : 'typed';
      setChecked({ given: value, inputMode });
      setPeeking(false);
      setSpeakNote(null);
      languageLog.interpretation('checked', {
        seq: entry.seq, via, inputMode, chars: Array.from(value).length,
      });
      window.setTimeout(() => commitRef.current?.focus?.({ preventScroll: true }), 0);
      return;
    }
    const given = checked ? checked.given : value;
    if (!given.trim()) return;
    committedRef.current = true;
    setSubmitted(true);
    stop();
    /**
     * HOW IT WAS GIVEN, on the row with the answer itself. The response is
     * still text — voice is an input method — so this is one field, not a
     * second kind of record, and it is what lets a grown-up reading the log
     * tell a spoken answer from a typed one instead of guessing.
     */
    const method = (checked ? checked.inputMode === 'voice' : Boolean(spokenFrom)) ? 'spoken' : 'typed';
    languageLog.rung('complete', { rung: entry.rung, seq: entry.seq, method });
    void save({
      seq: entry.seq, rung: entry.rung, given, method,
    });
  }, [value, saving, copyIncomplete, revealed, checked, isDictation, spokenFrom, stop, entry, onComplete]);

  useSchoolCommandListener((e) => {
    if (e.key === 'F8') {
      if (e.shiftKey && !meaningLang) return;
      e.preventDefault();
      // Playback must never spill into a live transcription take.
      if (speaking === 'recording' || speaking === 'opening') abandonSpeaking();
      if (e.shiftKey) hearMeaning({ refocus: false });
      else play({ refocus: false });
      return;
    }
    if (!checked || submitted) return;
    // Once the field is replaced by the comparison, the stage can advance
    // from the background without overriding a focused control.
    const owner = e.target?.closest?.('button, input, select, textarea, a[href], [contenteditable="true"]');
    if (owner && owner !== commitRef.current) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      submit(e.key === ' ' ? 'key:Space' : 'key:Enter');
    }
  }, { allowInInput: true });

  const onKeyDown = useCallback((e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
    if (canSpeak && e.key === SPEAK_KEY) {
      e.preventDefault();
      if (speaking === 'idle') speak();
      else if (speaking === 'recording') stopSpeaking();
      return;
    }
    if (canPeek && e.key === PEEK_KEY) {
      e.preventDefault();
      togglePeek();
      return;
    }
    // No Space branch. Space used to mean "play" while the field was empty,
    // which reads fine in English and is a trap in Korean: 오늘 온 사람 begins
    // with a word, then a space the learner cannot type. The key is a space.
    if (e.key === 'Enter') {
      e.preventDefault();
      // Enter while speaking finishes the take, rather than handing in whatever
      // the field held before it; and nothing is handed in mid-transcription.
      if (speaking === 'recording') { stopSpeaking(); return; }
      if (speaking !== 'idle') return;
      submit('key:Enter');
    }
  }, [submit, canPeek, togglePeek, canSpeak, speaking, speak, stopSpeaking]);

  const label = isCopying ? 'Copy the sentence' : isDictation ? 'Type what you hear' : 'Type what it means';

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (blocked && !isDictation && input && input.ownerDocument.activeElement === input) revealSubmit(commitRef.current);
  }, [blocked, isDictation]);

  useLayoutEffect(() => {
    if (!checked && !revealed) return;
    const button = commitRef.current;
    const viewport = button?.closest('.school-activity__content');
    const rung = button?.closest('.lang-rung');
    if (!viewport || !rung || button.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom) return;
    viewport.scrollTop += rung.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  }, [checked, revealed, saveIssue]);

  useLayoutEffect(() => {
    if (!speakNote && speaking === 'idle') return;
    if (speakNote && document.activeElement === document.body) inputRef.current?.focus({ preventScroll: true });
    const actions = speechActionsRef.current;
    const viewport = actions?.closest('.school-activity__content');
    if (!viewport) return;
    const bottom = actions.getBoundingClientRect().bottom;
    const limit = viewport.getBoundingClientRect().bottom;
    if (bottom > limit - 8) viewport.scrollTop += bottom - limit + 8;
  }, [speakNote, speaking]);

  return (
    <div className={`lang-rung lang-rung--${entry.rung}`} data-speaking={speakNote ? 'feedback' : speaking !== 'idle' ? speaking : undefined}
      data-save-issue={saveIssue ? 'true' : undefined} data-answer-feedback={checked || revealed ? 'true' : undefined}
      data-dictation-model={isDictation ? reveal : undefined}>
      {/* The prompt, answer and actions share the same workspace. */}
      <div className="lang-rung__stage">
        {/* Dictation gets the two column-aligned rows; interpretation gets the
            whole target sentence and a visible field, because there is no
            per-syllable correspondence to draw and an English answer aligned
            character by character would only leak its length. */}
        {isDictation
          ? (
            <>
              <label className="lang-rung__label lang-rung__dictation-label" htmlFor={`lang-input-${entry.seq}`}>
                {label}
              </label>
              {/* The meaning, small, above the strip — reinforcement, heard only
                  when asked for (a tap, or Shift+F8). */}
              {meaningText && (
                <SchoolButton variant="plain" type="button" tabIndex={-1} className="lang-rung__say lang-rung__source" onClick={hearMeaning}>
                  {meaningText}
                </SchoolButton>
              )}
              {/* The wrapper exists for the refusal flash: the strip renders what
                  `columnsFor` decided and holds no state, so "this keystroke was
                  refused" — which is about the keyboard, not about the sentence —
                  is carried here and styled through to the live column. Keyed on
                  the refusal count so a repeat inside the window still moves; see
                  `refusals` above. A tap on the writing area focuses the field. */}
              <div
                key={`strip-${refusals}`}
                className={`lang-rung__strip${refusing ? ' is-refused' : ''}`}
                role="presentation"
                onClick={() => inputRef.current?.focus({ preventScroll: true })}
              >
                <GlyphStrip columns={columns} groupWords={reveal !== 'none'} caret={!saving && !submitted} />
              </div>
            </>
          )
          : (
            <SchoolButton variant="plain" type="button" tabIndex={-1} className="lang-rung__say lang-rung__target" onClick={play}>
              {targetText}
            </SchoolButton>
          )}

        {blocked && speaking === 'idle' && !speakNote && (
          <p className="lang-rung__audio-notice" role="alert">Couldn’t play the sentence.</p>
        )}
        <div className="lang-rung__cues" role="group" aria-label="Sentence cues">
          {(!isDictation || !playing) && <QuietButton icon="play" word={played ? 'Play again' : 'Play'}
            caption={showShortcuts ? 'F8 plays' : null} onClick={play} disabled={speaking !== 'idle'} />}
          {playing && <QuietButton icon="stop" word="Stop" onClick={stopPlayback} />}
          {canReveal && <QuietButton word={REVEAL_WORD} onClick={doReveal} disabled={speaking !== 'idle'} />}
          {canPeek && (
            <QuietButton word={peeking ? 'Hide sentence' : 'Peek at sentence'} caption={showShortcuts ? 'F1' : null} onClick={togglePeek} />
          )}
        </div>

        {/* THE ANSWER, IN PLACE OF THE FIELD — not above it. Rendering both put
            a dead grey input, still holding half an answer, directly under the
            sentence it had just been handed: a standing invitation to type the
            answer back in, and on a panel a disabled field is barely
            distinguishable from a live one. There is nothing left to answer,
            so there is no field. It also says plainly what the record will
            say, because a child who does not know this counts differently will
            press it as if it were a hint. */}
        {checked && !revealed ? (() => {
          const parts = matchParts(answerText, checked.given);
          const lit = (list) => list.map((p, k) => (p.match
            ? <mark key={k} className="lang-check__match">{p.text}</mark>
            : <span key={k}>{p.text}</span>));
          return (
            <div className="lang-check" role="group" aria-label="Check your work">
              {!saveIssue && <p className="lang-check__title">Check your work</p>}
              <div className="lang-check__responses">
                <div className="lang-check__response">
                  <p className="lang-check__label">{checked.inputMode === 'voice' ? 'You said' : 'You typed'}</p>
                  <p className="lang-check__text" data-testid="check-given">{saveIssue ? checked.given : lit(parts.given)}</p>
                </div>
                {!saveIssue && <div className="lang-check__response">
                  <p className="lang-check__label">Model answer</p>
                  <p className="lang-check__text" data-testid="check-answer">{lit(parts.answer)}</p>
                </div>}
              </div>
              {!saveIssue && <p className="lang-check__note">Matching words are highlighted.</p>}
            </div>
          );
        })() : revealed ? (
          <div className="lang-rung__answer">
            <p className="lang-check__label">Model answer</p>
            <p className="lang-rung__answer-text">{answerText}</p>
            <p className="lang-rung__answer-note">
              This step will be recorded as shown.
            </p>
          </div>
        ) : (
          <>
          {!isDictation && <label className="lang-rung__label" htmlFor={`lang-input-${entry.seq}`}>{label}</label>}
          <input
            id={`lang-input-${entry.seq}`}
            ref={inputRef}
            className={`lang-rung__input${isDictation ? ' is-offscreen' : ''}`}
            type="text"
            lang={responseLang}
            /* Drives the School-wide in-page IME: dictation asks for the target
               script, interpretation for the source, and the mode follows focus
               with no keypress. F6 still overrides. */
            data-ime-lang={responseLang}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            onChange={(e) => {
              inputRevision.current += 1;
              // Nothing starts playing here any more. This line is where the loop
              // was armed — the first keystroke began audio that then ran until
              // submit — so the one job a keystroke has now is to be a keystroke.
              // (It also restarts the idle wait, via the effect's `value` dep.)
              setValue(e.target.value);
              // Emptied means started over: whatever is typed next is theirs
              // from the keys, not a transcript they edited, and the record
              // must not go on calling it spoken. An edit of a transcript is
              // still spoken — see `spokenFrom`.
              if (e.target.value.trim() === '') setSpokenFrom(null);
              // TYPE TO HIDE. The peek is over the moment the learner writes
              // anything — that is what stops it being copy mode with an extra
              // step, and it is why there is no timer and no cap.
              setPeeking(false);
              // Read from the composer DURING its own change event, which is the
              // only moment its answer is guaranteed current — see the note on
              // `typed` above for why the field's value will not do.
              setTyped(compositionState(e.target));
            }}
            onKeyDown={onKeyDown}
            disabled={saving}
          />
          </>
        )}
        {speakNote && (
          <div className="lang-rung__speech-note" role={speakNote.kind === 'status' ? 'status' : 'alert'} data-tone={speakNote.kind}>
            <strong>{speakNote.title}</strong>
            <p>{speakNote.kind !== 'status' && value.trim()
              ? speakNote.retainedDetail ?? 'Your typed answer is still here. Submit it or try speaking again.'
              : speakNote.detail}</p>
          </div>
        )}
        <SaveNotice issue={saveIssue} saving={saving} detail="Your work is still here." />
        <div className="lang-rung__commit" ref={speechActionsRef}>
          {canSpeak && speaking === 'idle' && (
            <QuietButton
              word={SPEAK_WORD}
              className="lang-rung__speak"
              caption={!speakNote && value.trim() ? 'Replaces typed answer' : showShortcuts ? 'F2' : null}
              onClick={speak}
            />
          )}
          {canSpeak && speaking === 'opening' && (
            <>
              <span className="lang-rung__status" role="status">Opening microphone…</span>
              <QuietButton word="Cancel" onClick={abandonSpeaking} />
            </>
          )}
          {canSpeak && speaking === 'recording' && (
            <SchoolButton variant="secondary" className="lang-rung__mic-live" keyHint={showShortcuts ? 'F2' : null} onClick={stopSpeaking}>
              <Icon name="stop" className="lang-rung__control-icon" />
              {SPEAK_STOP_WORD}
            </SchoolButton>
          )}
          {canSpeak && speaking === 'sending' && (
            <span className="lang-rung__status" role="status">Writing it down…</span>
          )}
          <SchoolButton
            ref={commitRef}
            data-save-retry={saveIssue ? true : undefined}
            density="compact"
            aria-disabled={saveIssue && saving ? true : undefined}
            aria-busy={saveIssue && saving ? true : undefined}
            onClick={() => submit('touch')}
            disabled={(!revealed && !checked && !value.trim()) || copyIncomplete || (!saveIssue && saving) || speaking !== 'idle'}
          >
            {saving ? 'Saving…' : saveIssue ? 'Try saving again' : (revealed || checked) ? 'Continue' : 'Submit'}
          </SchoolButton>
        </div>
      </div>
      {showShortcuts && meaningText && (
        <p className="lang-rung__keys" aria-hidden="true">Shift+F8: hear the meaning</p>
      )}
    </div>
  );
}
