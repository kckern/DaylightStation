import { useSchoolCommandListener } from '../../../portal/useSchoolCommands.js';
import { SchoolButton } from '../../../portal/SchoolButton.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSentenceAudio, clipsFor } from "../useSentenceAudio.js";
import { languageLog } from "../languageLog.js";
import Icon from "../../../home/icons/Icon.jsx";
import SaveNotice from './SaveNotice.jsx';

/** A control that owns its own keys — a focused button's Enter. The rung's
 *  keys never fire over one of these. */
const ownsKeys = (el) => Boolean(el?.closest?.('button, input, select, textarea, a[href], [contenteditable="true"]'));

/**
 * Repetition — the shadowing rung (design §1).
 *
 * Plays source, then target, then target again. There is nothing to submit:
 * the learner says the sentence aloud in the gap before the repeat, and
 * clearing the rung means having sat through it. That is deliberate — the 2016
 * app never scored this either, and a self-report button would only add a lie
 * the learner can tell.
 *
 * This is the only rung with no input requirement, which is why new sentences
 * enter here and why it is the one rung a bare touch panel can always run.
 *
 * A finished sentence STAYS. The learner chooses to hear it again or to move
 * on; the parent holds it on screen until they do, and the sentence they move
 * on to starts playing because they asked for it. The first pass ran the set
 * hands-free instead — one tap, then a sentence every few seconds, no gesture
 * behind any of them — which read as a conveyor belt: the one thing a child
 * could not do was ask for the sentence they had just heard one more time.
 */
export default function RepetitionRung({
  entry, audioUrl, nextEntry, onComplete, saving, saveIssue,
  onHold, onAdvance, startOnArrival = false, showShortcuts = false,
}) {
  const [phase, setPhase] = useState(entry.done ? 'done' : 'idle');
  const [sounding, setSounding] = useState(null);
  const rootRef = useRef(null);
  const sourceLang = entry.prompt?.[0]?.language;
  const targetLang = entry.prompt?.find((p) => p.role === 'target')?.language;
  // The key handler reads the phase through a ref so it is bound once per
  // sentence, not once per phase change.
  const phaseRef = useRef(phase);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  // A replay must not climb the rung twice. `handleEnd` runs at the end of
  // EVERY pass, and the second pass is a listen, not a new attempt: logging it
  // would credit a sentence the learner has already finished. Seeded from the
  // entry, because a held sentence is a FINISHED one and can be mounted afresh
  // — coming back from the Review shelf, say — with its attempt already saved.
  const credited = useRef(Boolean(entry.done));
  const save = useCallback(async () => {
    if (credited.current) return;
    credited.current = true;
    const result = await onComplete({ seq: entry.seq, rung: 'repetition' });
    if (result?.ok === false) {
      credited.current = false;
      setPhase('unsaved');
    } else setPhase('done');
  }, [entry.seq, onComplete]);

  const handleEnd = useCallback(() => {
    setPhase('done');
    setSounding(null);
    if (credited.current) return;
    languageLog.rung('complete', { rung: 'repetition', seq: entry.seq });
    // Held BEFORE the save resolves, not after: the save re-derives the day,
    // and the parent's ladder would otherwise step to the next rung in the
    // render between the two.
    onHold?.();
    // The three states this rung gained when it stopped being a conveyor belt —
    // held, replayed, advanced — were invisible from the day they shipped.
    // Without them a session reads as a run of `complete`s and there is no way
    // to tell a child who listened twice from one who was carried along, which
    // is the entire question the change was making answerable.
    languageLog.rung('held', { rung: 'repetition', seq: entry.seq });
    void save();
  }, [entry.seq, onHold, save]);

  const { playSequence, preload, stop, step, blocked } = useSentenceAudio({
    onSequenceEnd: handleEnd, onClip: setSounding, stopOnLoadError: true,
  });
  // One line on request, on a player of its own: the sequence above credits the
  // sentence when it ends, and hearing a single line again must credit nothing.
  const { playSequence: listenTo, stop: stopListening } = useSentenceAudio();

  useEffect(() => {
    setPhase(entry.done ? 'done' : 'idle');
    credited.current = Boolean(entry.done);
    setSounding(null);
    languageLog.rung('enter', { rung: 'repetition', seq: entry.seq });
    // Take the keyboard on arrival. The tap that brought the child here — a
    // ladder rung, the previous sentence's Next — leaves focus on THAT
    // control, and a Space pressed there would re-press it, not play this.
    rootRef.current?.focus?.({ preventScroll: true });
    // NOT keyed on `entry.done`: the save flips it true while the sentence is
    // still on screen, and re-running this would throw away the very choice the
    // learner just earned. Whether it is already credited is read at mount.
    return () => { stop(); stopListening(); };
  }, [entry.seq, stop]); // eslint-disable-line react-hooks/exhaustive-deps

  const interrupt = useCallback(() => {
    stop();
    setPhase(credited.current ? 'done' : 'idle');
  }, [stop]);

  /** Hear one line again — the sentence or its meaning — at any point. */
  const hear = useCallback((language) => {
    if (!language) return;
    if (phaseRef.current === 'playing') interrupt();
    languageLog.rung('hear', { rung: 'repetition', seq: entry.seq, language });
    listenTo([{ url: audioUrl(entry.seq, language), language }]);
  }, [audioUrl, entry.seq, listenTo, interrupt]);

  // Warm the next sentence while this one is on screen. Without this the gap
  // between sentences reads as the app hanging.
  useEffect(() => {
    if (!nextEntry) return;
    preload((nextEntry.prompt || []).map((p) => audioUrl(nextEntry.seq, p.language)));
  }, [nextEntry, audioUrl, preload]);

  // Every pass starts from a tap — the first one is what grants the browser the
  // audio activation that makes any of this audible, and nothing here plays
  // without one.
  const start = useCallback(() => {
    // A second pass over a sentence already credited is a REPLAY: the child
    // asked to hear it again. It climbs nothing, so it is not a `complete`, and
    // counting the two together would erase the distinction.
    if (phase === 'done') languageLog.rung('replayed', { rung: 'repetition', seq: entry.seq });
    stopListening();
    setPhase('playing');
    playSequence(clipsFor(entry, audioUrl));
  }, [entry, audioUrl, playSequence, phase, stopListening]);

  // The child pressed Next to get HERE, so this sentence plays without a second
  // tap. Once per mount — the component is keyed by sentence, so the ref is per
  // sentence — and never for a sentence merely arrived at: after Stop, or on the
  // first sentence of a rung, the disc waits to be pressed like any other.
  const arrived = useRef(false);
  useEffect(() => {
    if (!startOnArrival || arrived.current) return;
    arrived.current = true;
    start();
  }, [startOnArrival, start]);

  // A rejected play promise ends the sequence without its normal completion
  // callback. Return to a control the learner can actually use instead of
  // leaving the screen saying “tap Play” while offering only Stop.
  useEffect(() => {
    if (!blocked || phase !== 'playing') return;
    interrupt();
  }, [blocked, phase, interrupt]);

  const advance = useCallback(() => {
    languageLog.rung('advanced', { rung: 'repetition', seq: entry.seq });
    onAdvance?.();
  }, [entry.seq, onAdvance]);

  // Hands-free, the whole way through. Space or Enter is "go": play, stop,
  // then Next. Backspace or the left arrow is "again"; the right arrow is
  // Next. The first day on the Portal had none of this — Space did nothing on
  // this rung, and a child with a keyboard in their lap had to reach for the
  // glass at every sentence.
  useSchoolCommandListener((e) => {


      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      // F8 hears the sentence, Shift+F8 its meaning, whatever holds focus.
      if (e.key === 'F8') {
        e.preventDefault();
        hear(e.shiftKey ? sourceLang : targetLang);
        return;
      }
      const go = e.key === ' ' || e.key === 'Enter';
      const again = e.key === 'Backspace' || e.key === 'ArrowLeft';
      const next = e.key === 'ArrowRight';
      if (!go && !again && !next) return;
      if (ownsKeys(e.target)) return;
      const current = phaseRef.current;
      if (go) {
        e.preventDefault();
        if (current === 'idle') start();
        else if (current === 'playing') interrupt();
        else if (current === 'unsaved' && !saving) void save();
        else if (current === 'done' && !saving) advance();
        return;
      }
      if (again && (current === 'done' || current === 'idle')) { e.preventDefault(); start(); return; }
      if (next && current === 'done' && !saving) { e.preventDefault(); advance(); }

}, { allowInInput: true });

  // A tapped line hands the keys back to the stage, so Space is still the rung's.
  const tapToHear = (language) => () => {
    hear(language);
    rootRef.current?.focus?.({ preventScroll: true });
  };

  const waitingToRepeat = phase === 'playing' && !sounding && clipsFor(entry, audioUrl)[step]?.gapMs > 0;
  const instruction = waitingToRepeat ? <><strong>Your turn.</strong> Say the sentence.</>
    : phase === 'playing' ? (sounding?.role === 'source' ? 'Listen to the meaning' : 'Listen to the sentence')
      : phase === 'idle' ? 'Listen, then say the sentence' : null;

  return (
    <div ref={rootRef} tabIndex={-1} className="lang-rung lang-rung--repetition" data-save-issue={saveIssue ? 'true' : undefined}>
      <SchoolButton variant="plain" density="compact"
        type="button"
        tabIndex={-1}
        className={`lang-rung__say lang-rung__source${sounding?.language === sourceLang ? ' is-sounding' : ''}`}
        onClick={tapToHear(sourceLang)}
      >
        {entry.text?.[sourceLang]}
      </SchoolButton>
      <SchoolButton variant="plain" density="compact"
        type="button"
        tabIndex={-1}
        className={`lang-rung__say lang-rung__target${sounding?.language === targetLang ? ' is-sounding' : ''}`}
        onClick={tapToHear(targetLang)}
      >
        {entry.text?.[targetLang]}
      </SchoolButton>

      {blocked
        ? <p className="lang-rung__notice lang-rung__playback-error" role="alert">Audio didn’t play. {phase === 'done' ? 'Choose Play again to retry.' : 'Choose Play to retry.'}</p>
        : instruction && <p className="lang-rung__listen-state" data-turn={waitingToRepeat} role="status">{instruction}</p>}

      <SaveNotice issue={saveIssue} saving={saving} detail="You can save this step without playing the sentence again." />
      <div className="lang-rung__controls">
        {phase === 'unsaved' && (
          <SchoolButton density="compact" data-save-retry aria-disabled={saving || undefined} aria-busy={saving || undefined} onClick={save}>
            {saving ? 'Saving…' : 'Try saving again'}
          </SchoolButton>
        )}
        {phase === 'idle' && (
          <SchoolButton variant="primary" density="compact" onClick={start}>
            <Icon name="play" className="lang-rung__control-icon" />
            Play
          </SchoolButton>
        )}
        {phase === 'playing' && (
          <SchoolButton variant="secondary" density="compact"
            onClick={interrupt}
          >
            <Icon name="stop" className="lang-rung__control-icon" />
            Stop
          </SchoolButton>
        )}
        {/* The choice. Repeating is the quiet disc beside Play's, because it is
            the same act; moving on is the deliberate one, so it carries the
            weight. Both wait for the save — an attempt still in flight has
            nothing to offer yet. */}
        {phase === 'done' && saving && <span className="lang-rung__saved" role="status">Saving…</span>}
        {phase === 'done' && !saving && (
          <>
            <SchoolButton variant="secondary" density="compact" onClick={start}>
              <Icon name="restart" className="lang-rung__control-icon" />
              Play again
            </SchoolButton>
            <SchoolButton variant="primary" density="compact"
              onClick={advance}
            >
              Next
            </SchoolButton>
          </>
        )}
      </div>
      {showShortcuts && (!saving || phase === 'unsaved') && (
        <p className="lang-rung__keys" aria-hidden="true" data-pending={saving || undefined}>
          {phase === 'playing' ? 'Space: stop' : phase === 'done' ? 'Space: next · Backspace: play again' : phase === 'unsaved' ? 'Space: try saving again' : 'Space: play'}
        </p>
      )}
    </div>
  );
}
