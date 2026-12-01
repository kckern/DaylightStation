import { useEffect, useRef, useState } from 'react';
import { TouchButton } from "../../../../../../../../frontend/src/lib/ui/index.js";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";
import { dictationOffer } from "../CardLadderStartCard.jsx";
import { playScanCeremonyTone } from "../../../../selfService/scanCeremonySound.js";
import Icon from "../../../../home/icons/Icon.jsx";
import { nextActionLabel } from "../../../../result/nextAgendaItem.js";

/**
 * "Well done" in the language being learned, by target language code. The
 * day's last card is the child's own language cheering them before it turns
 * to English. A language with no entry here gets a single English side and no
 * turn — never a guessed translation a child would then learn.
 */
const CHEERS = Object.freeze({ ko: '잘했어요!' });

/** How long the cheer is read before the card turns to English. */
const TURN_AFTER_MS = 1200;
/** The cheer, the turn, a beat on "Great job!" — then the card settles into the result. */
export const SETTLE_AFTER_MS = 3200;
/** Cells on the climb row (one row at 1280 wide): past this, the last cell counts the rest as "+N". */
export const MAX_CAPS = 7;
/** Ticks drawn under one cap; a longer climb draws one tick and its count (×5). */
const MAX_TICKS = 3;

const reducedMotion = () => typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const minutes = (ms) => Math.max(0, Math.round((Number(ms) || 0) / 60000));

/**
 * End of a day's sitting — THE MOMENT THE DAY COUNTED, then what it came to.
 *
 * 2026-09-30: the day used to end on a heading, a grey line and equal buttons
 * ("a really ugly Done button, no ceremony"). So it opens on a card: the
 * learner's language says well done, the card turns to English (the same
 * transform-only flip every word card uses), and the scan ceremony's success
 * tone plays once. That is the credit moment.
 *
 * 2026-11-30 (owner): it no longer closes by itself. Closing after the cheer
 * dropped the child on a blank page, and the cheer alone told them nothing
 * about what they did. After SETTLE_AFTER_MS the card settles into ONE result
 * block that stays until the child leaves it:
 *
 *   [tick] Today counts                              9 min of 15
 *   You practised 7 words
 *   Moved up today   [key cap + ticks] [key cap + ticks] ...
 *   [ Next: Gratitude ]                  the one primary (Space / Enter)
 *   Practise more  Learn more words  Dictation      secondary (1, 2, D)
 *
 * The primary is "Next: <item>" when the day's picture names an owed item
 * (`next`, from `result/nextAgendaItem.js`), else "Back to my day"; either way
 * it leaves the sitting (`onExit`) and the child lands on their day, where the
 * next item waits. Space/Enter during the cheer only settles the card early,
 * so a child already pressing for Done never skips the result.
 */
export default function SummaryItem({
  item, langs = null, progress = null, next = null, onRespond = () => {}, onLearnMore = null, onExit,
  busy = false, dictation = null, onDictation = null,
}) {
  const offer = typeof onDictation === 'function' ? dictationOffer(dictation) : null;
  const leftRef = useRef(false);
  const leave = (action, run) => () => {
    if (busy && action !== 'next' && action !== 'back') return;
    if (!leftRef.current) {
      leftRef.current = true;
      cardLadderLog.resultCardLeft({ action });
    }
    run?.();
  };
  const drill = offer?.kind === 'drill' ? leave('dictation', () => onDictation('summary')) : null;
  const review = offer?.kind === 'ready' ? leave('review', () => onDictation('summary', { review: true })) : null;
  const more = leave('practise', () => onRespond({ done: true }));
  const canLearnMore = Number(item.learnMore) > 0 && typeof onLearnMore === 'function';
  const learnMore = canLearnMore ? leave('learn-more', () => onLearnMore('summary')) : null;
  const primaryAction = next?.state === 'next' ? 'next' : 'back';
  const exit = leave(primaryAction, () => onExit?.());

  const cheer = CHEERS[langs?.target] ?? null;
  const [turned, setTurned] = useState(false);
  const [settled, setSettled] = useState(false);
  const still = useRef(reducedMotion()).current;
  const celebrated = useRef(false);
  // Once per summary: the chime and the log line. The visible card is the
  // acknowledgement that must land; a blocked AudioContext only costs the
  // chime (the tone module never throws).
  useEffect(() => {
    if (celebrated.current) return;
    celebrated.current = true;
    const toned = playScanCeremonyTone('success');
    cardLadderLog.summaryCelebrated({ quizzed: item.quizzed ?? null, cheerLang: cheer ? langs?.target ?? null : null, toned });
  }, [cheer, item.quizzed, langs?.target]);
  // The turn is its own effect, so a remount (StrictMode, a re-render with new
  // langs) re-arms it rather than being swallowed by the once-guard above.
  useEffect(() => {
    if (!cheer) return undefined;
    const timer = setTimeout(() => setTurned(true), TURN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [cheer]);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  const moved = Array.isArray(item.movedUp) ? item.movedUp.filter((m) => m?.term && Number(m.steps) > 0) : [];
  const shownLogged = useRef(false);
  useEffect(() => {
    if (!settled || shownLogged.current) return;
    shownLogged.current = true;
    cardLadderLog.resultCardShown({
      quizzed: item.quizzed ?? null, movedUp: moved.length, activeMs: progress?.activeMs ?? null,
      next: next?.state === 'next' ? next.label : next?.state ?? null,
    });
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps

  const settle = () => setSettled(true);
  useCardLadderKeys(settled
    ? { ' ': exit, enter: exit, 1: more, ...(learnMore ? { 2: learnMore } : {}), ...((drill ?? review) ? { d: drill ?? review } : {}) }
    : { ' ': settle, enter: settle });

  if (!settled) {
    const cardClass = ['wl-card', 'wl-summary__card', turned && 'is-flipped', still && 'wl-card--still'].filter(Boolean).join(' ');
    const english = <div className="wl-card__face wl-summary__face"><p className="wl-summary__cheer" lang={langs?.anchor ?? 'en'}>Great job!</p></div>;
    return (
      <section className="wl-item wl-summary" aria-label="Done">
        <div className={cardClass} data-testid="summary-card" role="img" aria-label="Great job!">
          <span className="wl-card__inner">
            {cheer ? (
              <>
                <span className="wl-card__side wl-card__side--up">
                  <div className="wl-card__face wl-summary__face">
                    <p className="wl-summary__cheer" lang={langs.target}>{cheer}</p>
                  </div>
                </span>
                <span className="wl-card__side wl-card__side--down">{english}</span>
              </>
            ) : <span className="wl-card__side wl-card__side--up">{english}</span>}
          </span>
        </div>
      </section>
    );
  }

  const words = Number(item.quizzed) || 0;
  const noun = progress?.cards === 'see-and-type' ? 'card' : 'word';
  const activeMin = progress?.activeMs != null ? minutes(progress.activeMs) : null;
  const capMin = progress?.capMs ? minutes(progress.capMs) : null;
  const caps = moved.length > MAX_CAPS ? moved.slice(0, MAX_CAPS - 1) : moved;
  const extra = moved.length - caps.length;
  return (
    <section className="wl-item wl-summary wl-dayresult" aria-label="Done" data-testid="result-card">
      <div className="wl-dayresult__block">
        <div className="wl-dayresult__head">
          <p className="wl-dayresult__counts"><Icon name="keep" className="wl-dayresult__counts-tick" />Today counts</p>
          {activeMin != null && (
            <p className="wl-dayresult__time" aria-label={`${activeMin} minutes${capMin ? ` of ${capMin}` : ''} today`}>
              <strong>{activeMin} min</strong>{capMin ? <span> of {capMin}</span> : null}
            </p>
          )}
        </div>
        <p className="wl-summary__tally">You practised {words} {words === 1 ? noun : `${noun}s`}</p>
        {caps.length > 0 && (
          <div className="wl-dayresult__climb">
            <p className="wl-dayresult__label">Moved up today</p>
            <ol className="wl-dayresult__caps">
              {caps.map((m) => {
                const steps = Number(m.steps);
                return (
                  <li key={m.wordId} className="wl-dayresult__cap" aria-label={`${m.term} moved up ${steps} ${steps === 1 ? 'step' : 'steps'}`}>
                    <span className="wl-dayresult__term" lang={langs?.target ?? undefined}>{m.term}</span>
                    <span className="wl-dayresult__ticks" aria-hidden="true">
                      {Array.from({ length: steps > MAX_TICKS ? 1 : steps }, (_, i) => <Icon key={i} name="keep" className="wl-trail__tick" />)}
                      {steps > MAX_TICKS && <span className="wl-dayresult__more-ticks">×{steps}</span>}
                    </span>
                  </li>
                );
              })}
              {extra > 0 && <li className="wl-dayresult__cap wl-dayresult__cap--more">+{extra}</li>}
            </ol>
          </div>
        )}
        {/* New words were planned and none came (a catch-up day). */}
        {item.newWordsHeld && <p className="wl-summary__held">{canLearnMore ? 'New words next time — or tap Learn more words.' : 'New words next time.'}</p>}
        {offer && offer.kind !== 'drill' && <p className="wl-summary__dictation" role="status">{offer.text}</p>}
        {next?.state === 'all-done' && <p className="wl-dayresult__all-done">All done for today</p>}
        <TouchButton variant="primary" keyHint="Space" className="wl-summary__done" onClick={exit}>{nextActionLabel(next)}</TouchButton>
        <div className="wl-controls wl-controls--minor">
          <TouchButton variant="secondary" keyHint="1" disabled={busy} onClick={more}>Practise more</TouchButton>
          {learnMore && <TouchButton variant="secondary" keyHint="2" disabled={busy} onClick={learnMore}>Learn more words</TouchButton>}
          {drill && <TouchButton variant="secondary" keyHint="D" disabled={busy} onClick={drill}>{offer.text}</TouchButton>}
          {review && <TouchButton variant="secondary" keyHint="D" disabled={busy} onClick={review}>{offer.action}</TouchButton>}
        </div>
      </div>
    </section>
  );
}
