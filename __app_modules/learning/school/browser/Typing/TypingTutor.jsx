import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { useSchoolCommandListener } from '../portal/useSchoolCommands.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * TypingTutor — the barebones Drill (typing-tutor spec, Mode 1 only). Shows a
 * target line; the child types it with live per-character correctness and a
 * running WPM + accuracy; finishing a line advances through the lesson set and
 * ends on a short summary. No arcade, no weak-key targeting, no persistence —
 * those are named deferrals (see the spec and the README's typing note).
 *
 * The stats/status logic is the pure `typingEngine`; this component owns only
 * the keystroke capture, the timer, and the rendering. Keyboard input is a
 * window keydown listener (the Portal is touch-only for most apps, but typing
 * needs the Bluetooth keyboard by nature; there is nothing to focus).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LESSONS, computeCharStatuses, computeStats, applyKey } from "./typingEngine.js";
import { schoolLog } from "../schoolLog.js";
import { nextActionLabel, nextAgendaItem } from "../result/nextAgendaItem.js";

const mean = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0);

/**
 * The finish screen is a result card (2026-11-30): what the set came to (lines
 * finished, average speed and accuracy over the finished lines, from the same
 * `computeStats` the live bar shows), then ONE way on — "Next: <item>" from
 * the day's picture (`result/nextAgendaItem.js`) or "Back to my day" — with
 * Start over as the secondary. `onExit` is SchoolApp's goHome.
 */
export default function TypingTutor(props) {
  return (
    <SchoolActivityFrame layout="focus" className="school-typing-frame">
      <TypingExercise {...props} />
    </SchoolActivityFrame>
  );
}

function TypingExercise({ learnerId = null, onExit = null }) {
  const [lessonIndex, setLessonIndex] = useState(0);
  const [typed, setTyped] = useState('');
  const [startedAt, setStartedAt] = useState(null);
  const [now, setNow] = useState(0);
  const [finished, setFinished] = useState(false); // whole set complete
  // One {wpm, accuracy} per finished line, in order: the result card's figures.
  const [lines, setLines] = useState([]);

  const lesson = LESSONS[lessonIndex];
  const target = lesson?.text ?? '';

  const { statuses, caret } = useMemo(() => computeCharStatuses(target, typed), [target, typed]);
  const mistakes = statuses.filter(status => status === 'incorrect').length;
  const missedSpace = target[typed.length - 1] === ' ' && statuses[typed.length - 1] === 'incorrect';
  const elapsed = startedAt ? now - startedAt : 0;
  const stats = useMemo(() => computeStats(target, typed, elapsed), [target, typed, elapsed]);

  // Tick a clock only while a line is in progress, for a live WPM read.
  useEffect(() => {
    if (!startedAt || stats.done) return undefined;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [startedAt, stats.done]);

  const resetLine = useCallback(() => {
    setTyped('');
    setStartedAt(null);
    setNow(0);
  }, []);

  const advance = useCallback(() => {
    setLines((prev) => [...prev, { wpm: stats.wpm, accuracy: stats.accuracy }]);
    if (lessonIndex + 1 < LESSONS.length) {
      setLessonIndex((i) => i + 1);
      resetLine();
    } else {
      setFinished(true);
    }
  }, [lessonIndex, resetLine, stats.wpm, stats.accuracy]);

  const restart = useCallback(() => {
    setLessonIndex(0);
    setFinished(false);
    setLines([]);
    resetLine();
  }, [resetLine]);

  const result = useMemo(() => (finished ? {
    lines: lines.length, wpm: mean(lines.map((l) => l.wpm)), accuracy: mean(lines.map((l) => l.accuracy)),
  } : null), [finished, lines]);
  // Read once per finish: the board's picture of today, no server call.
  const next = useMemo(() => (finished ? nextAgendaItem(learnerId) : null), [finished, learnerId]);
  const primaryAction = next?.state === 'next' ? 'next' : 'back';
  const leftRef = useRef(false);
  const leave = useCallback((action, run) => {
    if (!leftRef.current) {
      leftRef.current = true;
      schoolLog.resultCard?.('left', { program: 'typing', action });
    }
    run?.();
  }, []);
  const goOn = useCallback(() => leave(primaryAction, () => onExit?.()), [leave, primaryAction, onExit]);
  const startOver = useCallback(() => leave('start-over', () => { leftRef.current = false; restart(); }), [leave, restart]);
  useEffect(() => {
    if (!result) return;
    schoolLog.resultCard?.('shown', { program: 'typing', ...result, next: next?.state === 'next' ? next.label : next?.state ?? null });
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keystroke capture. Prevent default on printable keys and Backspace so the
  // line doesn't scroll / the browser doesn't navigate back on Backspace.
  useSchoolCommandListener((event) => {
    if (finished) {
      if ((event.key === ' ' || event.key === 'Enter') && typeof onExit === 'function') {
        event.preventDefault();
        goOn();
      }
      return;
    }

    const isPrintable = event.key.length === 1;
    if (!isPrintable && event.key !== 'Backspace') return;
    event.preventDefault();
    const timestamp = Date.now();
    if (!startedAt && isPrintable) setStartedAt(timestamp);
    // Measure to the last key, including lines finished inside one clock tick.
    if (startedAt || isPrintable) setNow(timestamp);
    setTyped(previous => applyKey(previous, event.key, target));
  }, { preserveNativeActivation: true });

  // On line completion, log the result once (fires when `done` flips true).
  useEffect(() => {
    if (stats.done && startedAt) {
      schoolLog.typing?.('line-done', { lessonId: lesson.id, wpm: stats.wpm, accuracy: stats.accuracy });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stats.done]);

  if (finished) {
    return (
      <div className="school-typing school-typing--done">
        <section className="school-typing__result" data-testid="typing-result" aria-label="Typing result">
          <h2 className="school-typing__done-title">Typing practice complete</h2>
          <ul className="school-typing__figures">
            <li aria-label={`${result.lines} lines finished`}><strong>{result.lines}</strong><span>lines</span></li>
            <li aria-label={`${result.wpm} average words per minute`}><strong>{result.wpm}</strong><span>Avg. wpm</span></li>
            <li aria-label={`${result.accuracy}% accuracy`}><strong>{result.accuracy}%</strong><span>Avg. accuracy</span></li>
          </ul>
          {next?.state === 'all-done' && <p className="school-typing__all-done">All done for today</p>}
          {typeof onExit === 'function' && (
            <SchoolButton variant="primary" keyHint="Space" onClick={goOn}>{nextActionLabel(next)}</SchoolButton>
          )}
          <SchoolButton variant={typeof onExit === 'function' ? 'secondary' : 'primary'} onClick={startOver}>Start over</SchoolButton>
        </section>
      </div>
    );
  }

  return (
    <div className="school-typing">
      <div className="school-typing__bar">
        <span className="school-typing__lesson">{stats.done ? lesson.label : `Lesson ${lessonIndex + 1} of ${LESSONS.length} · ${lesson.label}`}</span>
        {!stats.done && (
          <span className="school-typing__stats">
            <span><strong>{stats.wpm}</strong> wpm</span>
            <span><strong>{stats.accuracy}</strong>% accuracy</span>
          </span>
        )}
      </div>

      <p className="school-typing__target" aria-label="Text to type">
        {target.split('').map((ch, i) => (
          <span
            key={i}
            className={[
              'school-typing__char',
              `is-${statuses[i]}`,
              i === caret ? 'is-caret' : '',
              ch === ' ' ? 'is-space' : '',
            ].filter(Boolean).join(' ')}
          >
            {ch === ' ' && statuses[i] === 'incorrect'
              ? <span aria-hidden="true">␣</span>
              : ch}
          </span>
        ))}
      </p>

      {stats.done ? (
        <div className="school-typing__linedone">
          <div className="school-typing__line-summary" role="status">
            <strong>Line {lessonIndex + 1} of {LESSONS.length} complete</strong>
            <span>{stats.wpm} wpm · {stats.accuracy}% accuracy · {mistakes} {mistakes === 1 ? 'slip' : 'slips'}</span>
          </div>
          <div className="school-typing__linedone-actions">
            <SchoolButton variant="secondary" type="button" onClick={resetLine}>Retry</SchoolButton>
            <SchoolButton variant="primary" type="button" onClick={advance}>
              {lessonIndex + 1 < LESSONS.length ? 'Next line' : 'Finish'}
            </SchoolButton>
          </div>
        </div>
      ) : (
        <p className="school-typing__hint">
          {missedSpace
            ? 'Expected a space. Press Backspace to fix it, or keep typing.'
            : 'Use your keyboard to type the line. You can fix mistakes with Backspace or keep going.'}
        </p>
      )}
    </div>
  );
}
