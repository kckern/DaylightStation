import { useEffect, useRef, useState } from 'react';
import { SubmitButton } from '#frontend/lib/ui/SubmitButton.jsx';
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";
import { dictationOffer } from "../CardLadderStartCard.jsx";
import { playScanCeremonyTone } from "../../../../selfService/scanCeremonySound.js";
import Icon from "../../../../home/icons/Icon.jsx";
import { nextActionLabel } from "../../../../result/nextAgendaItem.js";

/**
 * "Well done" in the language being learned, by target language code. The
 * result includes the target-language cheer when a translation is available.
 */
const CHEERS = Object.freeze({ ko: '잘했어요!' });

/** Cells on the climb row (one row at 1280 wide): past this, the last cell counts the rest as "+N". */
export const MAX_CAPS = 7;
const RETRY_ACTIONS = { respond: 'Practise more', 'learn-more': 'Learn more words' };

const minutes = (ms) => Math.max(0, Math.round((Number(ms) || 0) / 60000));

function SummaryAction({ pending, disabled, keyHint, onClick, children }) {
  return <SubmitButton as={SchoolButton} type="button" variant="secondary" density="compact" keyHint={keyHint}
    pending={pending} disabled={disabled} onClick={onClick} aria-label={pending ? 'Opening…' : undefined}>
    <span className="wl-dayresult__action-label">
      <span className="wl-dayresult__action-name">{children}</span>
      {pending && <span aria-hidden="true" className="wl-dayresult__pending-label">Opening…</span>}
    </span>
  </SubmitButton>;
}

/** The credit acknowledgement and next action appear together at the end of a sitting. */
export default function SummaryItem({
  item, langs = null, progress = null, next = null, onRespond = () => {}, onLearnMore = null, onExit,
  busy = false, notice = null, dictation = null, onDictation = null,
}) {
  const offer = typeof onDictation === 'function' ? dictationOffer(dictation) : null;
  const leftRef = useRef(false);
  const [attempted, setAttempted] = useState(null);
  useEffect(() => { if (!busy) setAttempted(null); }, [busy]);
  const leave = (action, run) => () => {
    const optional = action !== 'next' && action !== 'back';
    if (busy && optional) return;
    if (optional) setAttempted(action);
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
  const celebrated = useRef(false);
  const heading = useRef(null);
  const moved = Array.isArray(item.movedUp) ? item.movedUp.filter((m) => m?.term && Number(m.steps) > 0) : [];
  useEffect(() => {
    if (celebrated.current) return;
    celebrated.current = true;
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    const toned = playScanCeremonyTone('success');
    cardLadderLog.summaryCelebrated({ quizzed: item.quizzed ?? null, cheerLang: cheer ? langs?.target ?? null : null, toned });
    cardLadderLog.resultCardShown({
      quizzed: item.quizzed ?? null, movedUp: moved.length, activeMs: progress?.activeMs ?? null,
      next: next?.state === 'next' ? next.label : next?.state ?? null,
    });
  });

  useCardLadderKeys({ ' ': exit, enter: exit, 1: more, 2: learnMore, d: drill ?? review });

  const words = Number(item.quizzed) || 0;
  const noun = progress?.cards === 'see-and-type' ? 'card' : 'word';
  const opening = busy ? attempted : null;
  const retryAction = RETRY_ACTIONS[notice?.action] ?? (notice?.action === 'dictation' ? offer?.action ?? offer?.text : null);
  const activeMin = progress?.activeMs != null ? minutes(progress.activeMs) : null;
  const caps = moved.length > MAX_CAPS ? moved.slice(0, MAX_CAPS - 1) : moved;
  const extra = moved.length - caps.length;
  return (
    <section className="wl-item wl-summary wl-dayresult" aria-label="Done" data-testid="result-card">
      <div className="wl-dayresult__block">
        <h2 className="wl-summary__cheer" data-testid="summary-card" ref={heading} tabIndex={-1}>
          {cheer && <span lang={langs.target}>{cheer}</span>}
          <span lang="en">Great job!</span>
        </h2>
        <div className="wl-dayresult__head">
          <p className="wl-dayresult__counts"><Icon name="keep" className="wl-dayresult__counts-tick" />Today counts</p>
          {activeMin != null && (
            <p className="wl-dayresult__time">
              <strong>{activeMin} min</strong> practised
            </p>
          )}
        </div>
        <p className="wl-summary__tally">You practised {words} {words === 1 ? noun : `${noun}s`}</p>
        <div className="wl-dayresult__next">
          {next?.state === 'all-done' && <p className="wl-dayresult__all-done">All done for today</p>}
          <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" onClick={exit}>{nextActionLabel(next)}</SchoolButton>
        </div>
        <div className="wl-dayresult__extras" role="group" aria-label="Optional practice">
          <SummaryAction keyHint="1" pending={opening === 'practise'} disabled={busy} onClick={more}>Practise more</SummaryAction>
          {learnMore && <SummaryAction keyHint="2" pending={opening === 'learn-more'} disabled={busy} onClick={learnMore}>Learn more words</SummaryAction>}
          {(drill || review) && <SummaryAction keyHint="D"
            pending={opening === 'dictation' || opening === 'review'} disabled={busy} onClick={drill ?? review}>
            {drill ? offer.text : offer.action}
          </SummaryAction>}
        </div>
        {opening ? (
          <p className="wl-menu__status" role="status">
            {opening === 'learn-more' ? 'Loading new words…' : opening === 'practise' ? 'Opening practice…' : 'Opening dictation…'}
          </p>
        ) : notice && (
          <p className="wl-menu__status wl-menu__status--error" role="alert">
            {retryAction ? <>Could not reach school. Choose <strong>{retryAction}</strong> to try again.</> : notice.text}
          </p>
        )}
        {item.newWordsHeld && <p className="wl-summary__held">{canLearnMore ? 'New words next time — or tap Learn more words.' : 'New words next time.'}</p>}
        {offer && offer.kind !== 'drill' && <p className="wl-summary__dictation" role="status">{offer.text}</p>}
        {caps.length > 0 && (
          <div className="wl-dayresult__climb">
            <p className="wl-dayresult__label">Moved up today</p>
            <ol className="wl-dayresult__caps">
              {caps.map((m) => {
                const steps = Number(m.steps);
                return (
                  <li key={m.wordId} className="wl-dayresult__cap" aria-label={`${m.term} moved up ${steps} ${steps === 1 ? 'step' : 'steps'}`}>
                    <span className="wl-dayresult__term" lang={langs?.target ?? undefined}>{m.term}</span>
                    <span className="wl-dayresult__steps" aria-hidden="true">{steps} {steps === 1 ? 'step' : 'steps'}</span>
                  </li>
                );
              })}
              {extra > 0 && <li className="wl-dayresult__cap wl-dayresult__cap--more">+{extra}</li>}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}
