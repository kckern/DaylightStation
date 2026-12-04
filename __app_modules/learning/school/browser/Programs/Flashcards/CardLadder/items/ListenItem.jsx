import { useCallback, useEffect, useRef, useState } from 'react';
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import Icon from "../../../../home/icons/Icon.jsx";
import { FitText } from "../FitText.jsx";
import { startClip } from "../cardLadderAudio.js";
import { currentInput } from "../inputVia.js";
import { useCardLadderKeys } from "../useCardLadderKeys.js";

const GAP_MS = 1500;

/** Play each word in sequence. Stopping lets the learner replay without leaving the exercise. */
export default function ListenItem({ item, langs, resolveAssetUrl, onRespond, busy = false, saveFailed = false, onLayout }) {
  const words = item.words ?? [];
  const [current, setCurrent] = useState(0);
  const [phase, setPhase] = useState('idle');
  const playingRef = useRef(false);
  const run = useRef(0);
  const clip = useRef(null);
  const gap = useRef(null);

  const halt = useCallback(() => {
    run.current += 1;
    clip.current?.stop();
    clip.current = null;
    if (gap.current) {
      clearTimeout(gap.current.timer);
      gap.current.resume();
      gap.current = null;
    }
    playingRef.current = false;
  }, []);

  // `auto` on arrival; a replay (Again / F2) takes its trigger from the input
  // that asked, and every word in that run keeps it (spec §8 audio.played).
  const play = useCallback(async (auto = false, from = 0) => {
    if (playingRef.current || !words.length) return;
    const asked = currentInput();
    const trigger = auto === true || !asked ? 'auto' : asked === 'touch' ? 'touch' : 'key';
    const mine = ++run.current;
    playingRef.current = true;
    setPhase('playing');
    for (let i = from; i < words.length; i += 1) {
      if (mine !== run.current) return;
      setCurrent(i);
      const handle = startClip(resolveAssetUrl(words[i].audio), 'term', { trigger });
      clip.current = handle;
      const outcome = await handle.done;
      if (mine !== run.current) return;
      clip.current = null;
      if (handle.stopped) {
        playingRef.current = false;
        setPhase('stopped');
        return;
      }
      if (outcome !== 'ended') {
        playingRef.current = false;
        setPhase('unavailable');
        return;
      }
      if (i < words.length - 1) {
        await new Promise((resume) => {
          const timer = setTimeout(() => { gap.current = null; resume(); }, GAP_MS);
          gap.current = { timer, resume };
        });
      }
    }
    playingRef.current = false;
    setPhase('finished');
  }, [words, resolveAssetUrl]);

  useEffect(() => {
    play(true);
    return halt;
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => {
    if (!playingRef.current) return;
    halt();
    setPhase('stopped');
  };
  const advance = () => { if (!busy && !saveFailed) { stop(); onRespond({ done: true }); } };
  // F2 = hear it again; A stays a silent alias (not a typing item).
  const unavailable = phase === 'unavailable';
  const again = () => play(false, unavailable ? current : 0);
  useCardLadderKeys({ ' ': advance, enter: advance, f2: again, a: again, s: stop });
  const shown = Math.min(current, words.length - 1);
  const playing = phase === 'playing';
  const status = playing ? 'Playing' : phase === 'finished' ? 'Playback finished'
    : unavailable ? 'Audio didn’t play' : phase === 'stopped' ? 'Stopped' : 'Ready';
  return (
    <section className="wl-item wl-listen" aria-label="Listen">
      <h2 className="wl-instruction">Listen to the words</h2>
      <div className="wl-listen__player">
        {words.length > 0 ? (
          <>
            <div className="wl-listen__status" data-unavailable={unavailable} role="status">
              <span>{status}</span>
              <span>Word {shown + 1} of {words.length}</span>
            </div>
            <div className="wl-prompt">
              <FitText key={words[shown].wordId} role="term" text={words[shown].term} lang={langs.target} onFit={onLayout} />
            </div>
          </>
        ) : <p className="wl-listen__note" role="status">There’s no audio for these words yet.</p>}
        {unavailable && !saveFailed && <p className="wl-listen__note">You can continue without hearing this word.</p>}
        <div className="wl-controls">
          {words.length > 0 && (
            <SchoolButton variant="secondary" density="compact" keyHint={playing ? 'S' : 'F2'} onClick={playing ? stop : again}>
              <Icon name={playing ? 'stop' : 'restart'} /> {playing ? 'Stop audio' : unavailable ? 'Try audio again' : 'Play again'}
            </SchoolButton>
          )}
          {!saveFailed && <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" busy={busy} onClick={advance}>Continue</SchoolButton>}
        </div>
      </div>
    </section>
  );
}
