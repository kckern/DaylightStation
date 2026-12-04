import { SchoolButton } from '../../../../portal/SchoolButton.jsx';
import { useEffect, useRef, useState } from 'react';
import Icon from "../../../../home/icons/Icon.jsx";
import { FitText } from "../FitText.jsx";
import { playClip } from "../cardLadderAudio.js";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { useHardwareKeyboard } from "../../../../../../../../frontend/src/hooks/useHardwareKeyboard.js";
import { cardLadderLog } from "../cardLadderLog.js";
import { currentInput } from "../inputVia.js";
import { keypadFor } from "../targetScript.js";
import AnchorCue, { anchorCueAudio } from "./AnchorCue.jsx";
import ResultPanel from "./ResultPanel.jsx";

function targetLanguageName(code) {
  if (!code || typeof Intl.DisplayNames !== 'function') return null;
  try {
    return new Intl.DisplayNames('en', { type: 'language', fallback: 'none' }).of(code) ?? null;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

// Spec §6: the field has had focus this long with no keydown before the
// keypad opens itself. Once per item — a physical keyboard shows up as
// keydowns, and once one has, there is nothing left to detect.
const KEYPAD_AUTO_OPEN_MS = 10_000;
// A press this long on the field opens the keypad — the way back to it when a
// keyboard was detected (and the corner toggle hidden) but the child has none.
const LONG_PRESS_MS = 600;

// `keyboard.detected` is logged once per device: a localStorage marker, and a
// module flag for a browser with storage off (once per page load, then).
const KEYBOARD_LOGGED_KEY = 'card-ladder.keyboard-detected';
let keyboardLogged = false;
function logKeyboardOnce(itemId) {
  if (keyboardLogged) return;
  keyboardLogged = true;
  try {
    if (window.localStorage.getItem(KEYBOARD_LOGGED_KEY) === '1') return;
    window.localStorage.setItem(KEYBOARD_LOGGED_KEY, '1');
  } catch { /* storage off: this page load's one line stands */ }
  cardLadderLog.keyboardDetected({ itemId });
}

/**
 * Modes:
 *   copy       1.1 copy-type — the target is on screen; must match to continue.
 *   dictation  drill step — audio only (the item carries no term); must match
 *              to continue, like copy.
 *   graded     3.3 type-from-cue — judged by the server (meaning, not spelling);
 *              the verdict stays until Next. A graded item with task 1.4 is
 *              the dictation sign-off (ruling 2026-09-23): the term's audio is
 *              the whole prompt (`item.assets.audio`), played on show, with
 *              Listen to replay — judged exactly like 3.3.
 *   practice   drill step "type" — cue only, verdict until Next like graded
 *              (the drill's result has no score: a pass is just "Right!").
 *
 * `pending` (dictation only): the program is HOLDING this result because the
 * step already advanced — a match, or the third miss. That result is final,
 * so it is shown like a graded one ("Right!" / "It's X") with Next, not as a
 * retry prompt. Without `pending`, a dictation miss is a retry.
 *
 * NOT KNOWING IS NEVER A WALL (owner, 2026-11-03): every mode offers a way
 * out that submits an empty answer — the server's "Don't know". It is a miss
 * like any other (the card comes round again) and it answers with the word.
 * The label says what it does here:
 *   Show me     unjudged practice typing (the drill "type" step, and Write
 *               without help — a `typed` item with `graded: false`)
 *   Don't know  a graded item (3.3 / the 1.4 sign-off) and dictation: the step
 *               ends at once with the word, instead of retries
 *   Skip        copy: the word is on screen, so this is not a knowledge
 *               question — only a way past a step that will not take
 * Before this a stuck child typed "." or a run of backslashes to get past a
 * graded card (2026-11-03).
 */
export default function TypedItem({ item, mode, langs, resolveAssetUrl, onRespond, result = null, onContinue, busy = false, saveFailed = false, stageRef = null, pending = false, onLayout }) {
  const [value, setValue] = useState('');
  const [keypadOpen, setKeypadOpen] = useState(false);
  // The target script's on-screen keypad (Hangul's jamo keypad), or none: a
  // target with no keypad never auto-opens, long-presses or shows a toggle.
  const Keypad = keypadFor(langs?.targetScript);
  const hasKeypadRef = useRef(Boolean(Keypad));
  hasKeypadRef.current = Boolean(Keypad);
  const input = useRef(null);
  const word = item.word;
  const glossAudio = item.assets?.glossAudio ? resolveAssetUrl(item.assets.glossAudio) : null;
  const dictation = mode === 'dictation';
  // Graded dictation (the 1.4 sign-off): heard like a drill dictation, judged like 3.3.
  const heardSignOff = mode === 'graded' && item.task === '1.4';
  const hearsTerm = dictation || heardSignOff;
  // A dictation run's items carry the term clip in `assets.audio` (copy too).
  const termAudioId = hearsTerm ? item.assets?.audio : (word?.media?.audio ?? (item.source === 'dictation' ? item.assets?.audio : null));
  const termAudio = termAudioId ? resolveAssetUrl(termAudioId) : null;
  // A see-and-type quiz / review card (task K.1): the copy prompt, graded on
  // the first try — its verdict held until Next, like any graded item.
  const gradedCopy = mode === 'copy' && item.graded === true;
  const recoveryCopy = mode === 'copy' && item.source === 'typing-recovery';
  // Recovery copy and supported audio also hold the local verdict until Next.
  const holdsResult = mode === 'graded' || mode === 'practice' || (dictation && pending) || gradedCopy || recoveryCopy;
  const showsMe = mode === 'practice' || (mode === 'graded' && item.graded === false);
  // Dictation after its second miss shows the word ("It's 가위 — type it"): a copy now.
  const copying = mode === 'copy' || (dictation && Boolean(result?.answer));
  // In dictation a give-up steps the word back, so it is never "Skip" (final review M9).
  const giveUpLabel = showsMe ? 'Show me' : copying && !gradedCopy && item.source !== 'dictation' ? 'Skip' : "Don't know";
  // Answered = a final verdict is on screen. Busy only disables the field: the
  // keypad and its toggle stay mounted through a submit (no flicker, no lost
  // open state), and go only once there is nothing left to type.
  // A weekly-dictation run (spec 2026-11-06, UX audit #3): every verdict is
  // held with Next, and none of them names the word — a miss steps the word
  // back and the server re-serves it, so the result is never "the answer".
  const dictationRun = item.source === 'dictation';
  const answered = (holdsResult || dictationRun) && Boolean(result);
  const showCopyPrompt = mode === 'copy' && !(recoveryCopy && answered);
  const fieldDisabled = busy || answered;
  // A physical keyboard, on the shared evidence (`lib/hardwareKeyboard.js`:
  // a real letter/digit keypress — never keyCode 229 / Unidentified / a
  // composing key — remembered per device, or the fleet registry). Once
  // known, the keypad toggle hides and never auto-opens.
  const keyboard = useHardwareKeyboard();
  const keyboardRef = useRef(keyboard);
  keyboardRef.current = keyboard;
  useEffect(() => { if (keyboard) logKeyboardOnce(item.id); }, [keyboard]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-open bookkeeping. Refs, not state: read inside a timer callback and
  // a document listener, neither of which should re-run when the value they
  // read changes. `fieldDisabledRef` and `itemIdRef` are updated on every
  // render (plain assignment — cheap, and always current by the time an
  // async callback reads them, well ahead of any real timer firing) so the
  // 10 s timer sees whatever is true AT FIRE TIME, not what was true when it
  // was scheduled: `busy`/`result` change without `item.id` changing, so the
  // effect that scheduled the timer never re-runs to pick them up itself.
  const keypadOpenRef = useRef(false);
  const keypadUsedRef = useRef(false); // auto-open attempted (fired or cancelled) for this item
  const autoTimerRef = useRef(null);
  const fieldDisabledRef = useRef(fieldDisabled);
  const itemIdRef = useRef(item.id);
  useEffect(() => { keypadOpenRef.current = keypadOpen; }, [keypadOpen]);
  fieldDisabledRef.current = fieldDisabled;
  itemIdRef.current = item.id;

  // For showme.used `ms` (spec §8): time since this item appeared.
  const shownAtRef = useRef(Date.now());
  useEffect(() => {
    const thisItemId = item.id;
    shownAtRef.current = Date.now();
    setValue('');
    input.current?.focus();
    if ((mode === 'copy' || hearsTerm) && termAudio) playClip(termAudio, 'term', { trigger: 'auto' });
    if (item.cue?.type === 'audio' && glossAudio) playClip(glossAudio, 'gloss', { trigger: 'auto' });
    // Keypad: closed and re-armed to auto-open once per item.
    setKeypadOpen(false);
    keypadUsedRef.current = false;
    clearTimeout(autoTimerRef.current);
    // Dictation opens it at once (no 10 s wait) unless a keyboard is known.
    if (dictationRun && hasKeypadRef.current && !keyboardRef.current) {
      keypadUsedRef.current = true;
      setKeypadOpen(true);
      cardLadderLog.keypadToggled({ auto: true, open: true, via: 'dictation' });
      return undefined;
    }
    autoTimerRef.current = setTimeout(() => {
      if (keypadUsedRef.current) return;
      keypadUsedRef.current = true;
      // Skip — never reschedule — if the item has since moved on, or the
      // field is mid-submit / already answered. Opening the keypad (and
      // stealing focus) over a "Checking…" state or a result already on
      // screen would be a surprise, not a convenience.
      if (!hasKeypadRef.current || itemIdRef.current !== thisItemId || fieldDisabledRef.current || keyboardRef.current) return;
      setKeypadOpen(true);
      // Mirrors toggleKeypad: the child may have tapped Hear it or another
      // control in the idle window, and the keypad is useless if the field
      // that lost focus never gets it back.
      input.current?.focus();
      cardLadderLog.keypadToggled({ auto: true, open: true });
    }, KEYPAD_AUTO_OPEN_MS);
    return () => clearTimeout(autoTimerRef.current);
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A copy mismatch starts the retry from an empty field. Never select-all: the
  // in-page composer inserts at the caret, so a selection would not be replaced.
  useEffect(() => {
    if (result && !holdsResult && result.correct === false) { setValue(''); input.current?.focus(); }
  }, [result, holdsResult]);

  /**
   * "Closes on the first physical keydown" (spec §6). This has to be a
   * `document` capture listener, not the field's own `onKeyDown`: in Korean
   * mode `HangulTypingProvider` consumes a real jamo key and calls
   * `stopPropagation()` on ITS OWN document-capture listener, which — since
   * that listener is mounted once at the top of School, long before this
   * item exists — halts propagation before it would ever reach a listener on
   * the input itself. Two listeners on the SAME node (`document`) are not
   * subject to that halt; only listeners further down the tree are. So this
   * effect adds its own `document` capture listener rather than relying on
   * bubbling to the field, and identifies "was this our field" by
   * `event.target`, which is fixed at dispatch time regardless of which node
   * is currently running listeners.
   */
  useEffect(() => {
    const onPhysicalKeydown = (event) => {
      if (event.target !== input.current) return;
      clearTimeout(autoTimerRef.current);
      keypadUsedRef.current = true;
      if (keypadOpenRef.current) {
        setKeypadOpen(false);
        cardLadderLog.keypadToggled({ auto: true, open: false });
      }
    };
    document.addEventListener('keydown', onPhysicalKeydown, true);
    return () => document.removeEventListener('keydown', onPhysicalKeydown, true);
  }, []);

  const longPress = useRef(null);
  const endLongPress = () => { clearTimeout(longPress.current); longPress.current = null; };
  const startLongPress = () => {
    endLongPress();
    if (!hasKeypadRef.current || keypadOpenRef.current || fieldDisabledRef.current) return;
    longPress.current = setTimeout(() => {
      longPress.current = null;
      clearTimeout(autoTimerRef.current);
      keypadUsedRef.current = true;
      setKeypadOpen(true);
      cardLadderLog.keypadToggled({ auto: false, open: true, via: 'long-press' });
      input.current?.focus();
    }, LONG_PRESS_MS);
  };
  useEffect(() => endLongPress, []);

  const toggleKeypad = () => {
    clearTimeout(autoTimerRef.current);
    keypadUsedRef.current = true;
    const next = !keypadOpen;
    setKeypadOpen(next);
    cardLadderLog.keypadToggled({ auto: false, open: next });
    input.current?.focus();
  };

  const submit = () => {
    if (busy || !value.trim()) return;
    onRespond({ typed: value });
    if (holdsResult) { input.current?.blur(); stageRef?.current?.focus(); }
  };
  const giveUp = () => {
    if (busy || answered) return;
    cardLadderLog.showMeUsed({ itemId: item.id, mode, label: giveUpLabel, via: currentInput(), ms: Date.now() - shownAtRef.current });
    onRespond({ typed: '' });
    input.current?.blur(); stageRef?.current?.focus();
  };
  // F2 = hear it again, the one key that works from inside the field (it
  // types nothing). Never a letter here: on the Korean layout H is ㅗ.
  // Answered: F2 replays the revealed word (the result carries its audio).
  const answerAudio = answered && result?.audio ? resolveAssetUrl(result.audio) : null;
  const hear = answerAudio
    ? () => playClip(answerAudio, 'term')
    : (mode === 'copy' || (hearsTerm && !answered)) && termAudio
    ? () => playClip(termAudio, 'term')
    : holdsResult && anchorCueAudio(item, resolveAssetUrl) ? () => playClip(anchorCueAudio(item, resolveAssetUrl), 'gloss') : null;
  useCardLadderKeys({
    ...(result && (holdsResult || dictationRun) ? { ' ': onContinue, enter: onContinue } : {}),
    f2: hear,
    ...(!answered ? { '\\': giveUp } : {}),
  });
  const keypadShowing = keypadOpen && !answered && !saveFailed;
  const showKeypadToggle = Keypad && (!keyboard || dictationRun);
  const targetLanguage = holdsResult && targetLanguageName(langs.target);
  const copyInstruction = /[?？]\s*$/.test(word?.term ?? '') ? 'Copy the question'
    : word?.kind === 'phrase' ? 'Copy the phrase' : 'Copy the word';
  const instruction = hearsTerm ? 'Write what you hear'
    : gradedCopy || recoveryCopy ? 'Type what you see'
      : holdsResult ? (targetLanguage ? `Type it in ${targetLanguage}` : 'Type the answer') : copyInstruction;
  return (
    <section
      className={`wl-item wl-typed${keypadShowing ? ' wl-typed--keypad' : ''}`}
      aria-label={instruction}
    >
      {(!answered || dictationRun) && <h2 className="wl-instruction">{instruction}</h2>}
      <div className={showCopyPrompt && termAudio && !answered ? 'wl-prompt wl-typed__copy-prompt' : 'wl-prompt'}>
        {showCopyPrompt && (
          <div className="wl-typed__copy-term">
            <FitText role="term" text={word?.term ?? ''} lang={langs.target} onFit={onLayout} />
          </div>
        )}
        {showCopyPrompt && termAudio && !answered && (
          <SchoolButton variant="secondary" density="compact" keyHint="F2" onClick={() => playClip(termAudio, 'term')}>
            <Icon name="volume" /> Hear it
          </SchoolButton>
        )}
        {hearsTerm && !answered && <SchoolButton variant="secondary" density="compact" keyHint="F2" onClick={() => termAudio && playClip(termAudio, 'term')}><Icon name="volume" /> Listen</SchoolButton>}
        {holdsResult && !heardSignOff && mode !== 'copy' && <AnchorCue item={item} resolveAssetUrl={resolveAssetUrl} lang={langs.anchor} keyHint={answerAudio ? null : 'F2'} />}
      </div>
      {!answered && (
        <div className="wl-typed__answer-row">
          <input
            ref={input}
            className="wl-typed__field"
            type="text"
            lang={langs.target}
            data-ime-lang={langs.target}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            disabled={fieldDisabled && !saveFailed}
            readOnly={saveFailed}
            aria-label="Your answer"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') { e.preventDefault(); submit(); }
              // Give up and see the word: the hunted-for Backslash, like Skip
              // elsewhere. Nobody types a backslash into an answer.
              else if (e.code === 'Backslash' && !answered) { e.preventDefault(); giveUp(); }
            }}
            onPointerDown={startLongPress}
            onPointerUp={endLongPress}
            onPointerLeave={endLongPress}
            onPointerCancel={endLongPress}
          />
          {showKeypadToggle && !saveFailed && (
            <SchoolButton variant="secondary" density="compact"
              className="wl-typed__keypad-toggle"
              disabled={busy}
              aria-pressed={keypadOpen}
              onClick={toggleKeypad}
            >
              <Icon name="writing" />
              {keypadOpen ? 'Hide keypad' : 'Show keypad'}
            </SchoolButton>
          )}
        </div>
      )}
      {Keypad && (
        <Keypad
          open={keypadShowing}
          onToggle={showKeypadToggle ? undefined : toggleKeypad}
          onSubmit={submit}
          submitDisabled={busy || !value.trim()}
          onGiveUp={giveUp}
          giveUpLabel={giveUpLabel}
          giveUpDisabled={busy}
          focusTarget={() => input.current?.focus()}
        />
      )}
      {answered && dictationRun && (
        <p className="wl-verdict wl-verdict--dictation" role="status">
          {result.correct ? 'That\'s it!' : 'Not quite — let\'s look at it again'}
        </p>
      )}
      {answered && !dictationRun && (
        <ResultPanel
          itemId={item.id}
          correct={Boolean(result.correct)}
          score={result.score ?? null}
          answer={result.answer}
          answerLang={langs.target}
          typed={value || null}
          reason={result.reason ?? null}
          audio={answerAudio}
          gaveUp={result.judge === 'dont-know' || result.dontKnow === true || (recoveryCopy && result.skipped === true)}
          match={result.match ?? null}
          near={result.near === true}
        />
      )}
      <div className="wl-controls">
        {/* A copy mismatch is a retry, not a terminal result — only a GRADED
            result hides the submit button; copy mode keeps it for the retry. */}
        {!saveFailed && !keypadShowing && (!result || (!holdsResult && !dictationRun && result?.correct === false)) && (
          <>
            <SchoolButton variant="secondary" density="compact" keyHint="\\" disabled={busy} onClick={giveUp}>{giveUpLabel}</SchoolButton>
            <SchoolButton className="wl-drill__forward" density="compact" keyHint="Enter" busy={busy} disabled={!value.trim()} onClick={submit}>{busy ? 'Checking…' : 'Check'}</SchoolButton>
          </>
        )}
        {!holdsResult && !dictationRun && result?.correct === false && (
          <p className="wl-verdict" role="status">
            {!dictation && 'Try again — copy it exactly.'}
            {/* Dictation reveals the term only after the second miss (the server
                sends `answer` then) — from there the step is a copy. */}
            {dictation && !result.answer && 'Not quite — listen again and have another go.'}
            {dictation && result.answer && <>It&apos;s <span lang={langs.target}>{result.answer}</span> — type it</>}
          </p>
        )}
        {(holdsResult || dictationRun) && result && <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" onClick={onContinue}>Next</SchoolButton>}
      </div>
    </section>
  );
}
