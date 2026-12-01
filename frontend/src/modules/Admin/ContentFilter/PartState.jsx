import { partState } from './partState.js';
import { StateIcon } from './partVisuals.jsx';

/** The part's state, said once on the card: icon and word, in the tone partState.js gives it. */
export function PartState({ row, refining = null }) {
  const s = partState(row, { refining });
  return (
    <span className={`cf-state is-${s.tone}`} role="status" data-state={s.key} title={s.text}>
      <StateIcon state={s} />
      <span className="cf-state__text">{s.text}</span>
    </span>
  );
}
