import { Button } from '../../../lib/ui/Button.jsx';

/**
 * What is playing: the filtered film or the original (the filter lifted where the film is). One
 * pill of two radios; the one that is on is the state, clicking the other flips it (key W).
 * `onToggle` is the same call W makes. Green is the safe state, amber the one to watch out for.
 */
export function ModePill({ original = false, onToggle, disabled = false }) {
  const choose = (toOriginal) => { if (disabled || toOriginal === original) return; onToggle?.(); };
  return (
    <div className="cf-mode" role="radiogroup" aria-label="What is playing" data-mode={original ? 'original' : 'filtered'}>
      <Button bare role="radio" aria-checked={!original} disabled={disabled} className="cf-mode__opt" data-opt="filtered"
        title="The film with its filter on" onClick={() => choose(false)}>Filtered</Button>
      <Button bare role="radio" aria-checked={original} disabled={disabled} className="cf-mode__opt" data-opt="original"
        title="Lift the filter off where the film is, to see what it hides. No setting changes (W)" onClick={() => choose(true)}>Original</Button>
      <kbd className="cf-keybar__key">W</kbd>
    </div>
  );
}

export default ModePill;
