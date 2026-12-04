import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { useCardLadderKeys } from "../useCardLadderKeys.js";

/**
 * The end of a weekly-dictation run (spec 2026-11-06, UX audit #4): an
 * explicit screen, never a ladder item by surprise. "Ready" only when every
 * word of the week was written blind twice AND none is waiting on a grown-up
 * (audit #5) — otherwise it says which words still need one. Acknowledging
 * the result returns the learner to their sitting.
 */
export default function DictationReadyItem({ item, onRespond, busy = false, returnFailed = false }) {
  const finish = () => { if (!busy) onRespond({ done: true }); };
  useCardLadderKeys({ ' ': finish, enter: finish });
  const needsRecording = item.needsRecording?.length ?? 0;
  const missing = item.unknown?.length ?? 0;
  const total = (item.wordCount ?? 0) + needsRecording + missing;
  const needsHelp = needsRecording > 0 || missing > 0;
  const readyMessage = item.wordCount === 1
    ? 'You can write this word by listening.'
    : `You can write all ${item.wordCount} words by listening.`;

  return (
    <section className="wl-item wl-dictation-ready" aria-label="Dictation">
      <div className="wl-dictation-ready__card">
        <h2 className="wl-dictation-ready__title" data-ready={item.ready}>
          {item.ready ? 'Weekly dictation complete' : needsHelp ? 'Dictation needs a grown-up' : 'Dictation progress'}
        </h2>
        {item.ready
          ? <p className="wl-dictation-ready__line">{readyMessage}</p>
          : <p className="wl-dictation-ready__line">{item.wordsDone ?? 0} of {total} words done</p>}
        {needsHelp && (
          <div className="wl-dictation-ready__waiting">
            <p>Ask a grown-up to help with the remaining words.</p>
            <ul>
              {needsRecording > 0 && <li>{needsRecording === 1 ? 'One word needs its recording.' : `${needsRecording} words need recordings.`}</li>}
              {missing > 0 && <li>{missing === 1 ? 'One word is not in your deck yet.' : `${missing} words are not in your deck yet.`}</li>}
            </ul>
          </div>
        )}
        <div className="wl-dictation-ready__actions">
          <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" busy={busy} onClick={finish}>{busy ? 'Returning…' : 'Back to cards'}</SchoolButton>
          {returnFailed && !busy && <p className="wl-menu__status wl-menu__status--error" role="alert">Couldn’t return to your cards. Choose Back to cards to try again.</p>}
        </div>
      </div>
    </section>
  );
}
