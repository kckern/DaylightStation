import { Button } from '@mantine/core';
import { IconArrowBackUp, IconMinus, IconPlus, IconRestore } from '@tabler/icons-react';
import { fineTimecode } from './TimingStrip.jsx';
import { blurCaption, isCurrentEffect } from './EffectMenu.jsx';
import { EffectValueIcon } from './partVisuals.jsx';

/**
 * The fix row (owner, 2026-12-01: "Fix it" opens a labelled row): one 40 px line, always there so the
 * card never changes height. Closed it is one quiet hint. Open it holds the two timing edges, each a
 * time with "−" and "+" (50 ms), then one button per effect and the two ways back. Every control
 * carries a word; no accent colour (the chip of the active edge is outlined, not filled).
 */
const STEP = 0.05;
const EDGES = [['In', 'In'], ['Out', 'Out']];

export function FixRow({ open = false, row = null, span = [0, 0], activeEdge = 0, onActiveEdge = () => {}, onNudge = () => {},
  effects = [], onEffect = () => {}, canUndoTiming = false, onUndoTiming = () => {}, canReset = false, onReset = () => {},
  disabled = false, maxHideSec = null, note = null }) {
  return (
    <div className="cf-fix" data-open={open ? 'true' : 'false'} role="group" aria-label="Fix timing or effect">
      {open ? (
        <>
          {EDGES.map(([name], edge) => (
            <span key={name} className="cf-fix__edge">
              <Button size="compact-sm" variant="default" className="cf-fix__step" disabled={disabled} aria-label={`${name} 50 ms earlier`}
                onClick={() => { onActiveEdge(edge); onNudge(edge, -STEP); }}><IconMinus size={14} aria-hidden="true" /></Button>
              <button type="button" className="cf-fix__chip" aria-pressed={activeEdge === edge} onClick={() => onActiveEdge(edge)}
                title={`${name} edge: , and . nudge it`}>
                <span className="cf-fix__chip-name">{name}</span>
                <span className="cf-fix__time">{fineTimecode(span[edge])}</span>
              </button>
              <Button size="compact-sm" variant="default" className="cf-fix__step" disabled={disabled} aria-label={`${name} 50 ms later`}
                onClick={() => { onActiveEdge(edge); onNudge(edge, STEP); }}><IconPlus size={14} aria-hidden="true" /></Button>
            </span>
          ))}
          <span className="cf-fix__divider" aria-hidden="true" />
          {effects.map(([k, label, value]) => (
            <Button key={k} size="compact-sm" variant="default" className="cf-fix__fx" disabled={disabled} aria-pressed={isCurrentEffect(row, value)}
              title={value === 'blur' && blurCaption(row, maxHideSec) ? `${label}: ${blurCaption(row, maxHideSec)}` : undefined}
              onClick={() => onEffect(k.toLowerCase())}>
              <span className="cf-fix__fx-in"><EffectValueIcon value={value} size={14} />{label}<kbd className="cf-keybar__key">{k}</kbd></span>
            </Button>
          ))}
          {canUndoTiming || canReset ? <span className="cf-fix__divider" aria-hidden="true" /> : null}
          {canUndoTiming ? (
            <Button size="compact-sm" variant="subtle" color="gray" className="cf-fix__back" disabled={disabled} onClick={onUndoTiming}>
              <span className="cf-fix__fx-in"><IconArrowBackUp size={14} aria-hidden="true" />Undo timing change</span>
            </Button>
          ) : null}
          {canReset ? (
            <Button size="compact-sm" variant="subtle" color="gray" className="cf-fix__back" disabled={disabled} onClick={onReset}
              title="Drop the hand fix and use the measured timing">
              <span className="cf-fix__fx-in"><IconRestore size={14} aria-hidden="true" />Back to measured timing</span>
            </Button>
          ) : null}
        </>
      ) : (
        <span className="cf-fix__hint"><kbd className="cf-keybar__key">E</kbd> fix timing or effect · , . nudge · I O mark · drag an edge · wheel zooms</span>
      )}
      {note ? <span className="cf-fix__note" role="status">{note}</span> : null}
    </div>
  );
}

export default FixRow;
