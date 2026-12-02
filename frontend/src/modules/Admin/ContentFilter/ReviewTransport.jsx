import { IconPlayerPlay, IconPlus } from '@tabler/icons-react';
import { KeyButton } from './DecisionBar.jsx';
import { ModePill } from './ModePill.jsx';

/**
 * The film's own controls, directly under the picture: what is playing (Filtered | Original), play
 * and pause, play the part in hand, and add a part at the playhead. The card below keeps the decisions.
 */
export function ReviewTransport({ original = false, onToggle, onPlayPause, onPlayPart, onAddPart, addDisabled = false, modeDisabled = false }) {
  return (
    <div className="cf-transport">
      <ModePill original={original} onToggle={onToggle} disabled={modeDisabled} />
      <KeyButton k="Space" role="secondary" color="gray" onClick={onPlayPause} title="Play or pause the film (Space)"
        icon={<IconPlayerPlay size={16} aria-hidden="true" />}>Play / pause</KeyButton>
      <KeyButton k="↵" role="secondary" color="gray" onClick={onPlayPart} title="Play this part with its effect, from 4 s before (Enter)">Play part</KeyButton>
      <span className="cf-transport__spacer" />
      <KeyButton k="/" role="secondary" color="gray" disabled={addDisabled} onClick={onAddPart} title="Add a part at the playhead (/)"
        icon={<IconPlus size={14} aria-hidden="true" />}>Part</KeyButton>
    </div>
  );
}

export default ReviewTransport;
