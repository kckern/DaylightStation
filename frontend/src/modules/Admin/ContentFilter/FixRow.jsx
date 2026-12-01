import { useEffect, useRef, useState } from 'react';
import { Button } from '@mantine/core';
import { IconArrowBackUp, IconChevronDown, IconMinus, IconPlus, IconRestore } from '@tabler/icons-react';
import { fineTimecode } from './TimingStrip.jsx';
import { EffectMenu, blurCaption, isCurrentEffect } from './EffectMenu.jsx';
import { EffectValueIcon } from './partVisuals.jsx';

/**
 * The fix row (owner, 2026-12-01: "Fix it" opens a labelled row): one 40 px line, always there so the
 * card never changes height. Closed it is one quiet hint. Open it holds the two timing edges, each a
 * time with "−" and "+" (50 ms), then one button per effect and the two ways back. Every control
 * carries a word; no accent colour (the chip of the active edge is outlined, not filled).
 */
const STEP = 0.05;
/**
 * At or under this width (px) the effects collapse into one Effect menu and the two ways back shorten.
 * The full row (both edges, three effects, both ways back in words) needs about 990 px; the row is the
 * review column's full width since the 2026-12-01 layout, 1060 px at 1920 and 668 px at 1440.
 */
export const NARROW_PX = 1000;
const EDGES = [['In', 'In'], ['Out', 'Out']];

export function FixRow({ open = false, row = null, span = [0, 0], activeEdge = 0, onActiveEdge = () => {}, onNudge = () => {},
  effects = [], onEffect = () => {}, canUndoTiming = false, onUndoTiming = () => {}, canReset = false, onReset = () => {},
  disabled = false, edgesDisabled = false, maxHideSec = null, note = null }) {
  // Measured, not a CSS switch: the narrow layout swaps controls, so only one set is ever in the page.
  const root = useRef(null);
  const [narrow, setNarrow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { const w = el.getBoundingClientRect().width; setNarrow(w > 0 && w <= NARROW_PX); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const stepOff = disabled || edgesDisabled;
  return (
    <div className="cf-fix" ref={root} data-open={open ? 'true' : 'false'} data-narrow={narrow ? 'true' : 'false'} role="group" aria-label="Fix timing or effect">
      {open ? (
        <div className="cf-fix__controls">
          {EDGES.map(([name], edge) => (
            <span key={name} className="cf-fix__edge">
              <Button size="compact-sm" variant="default" className="cf-fix__step" disabled={stepOff} aria-label={`${name} 50 ms earlier`}
                onClick={() => { onActiveEdge(edge); onNudge(edge, -STEP); }}><IconMinus size={14} aria-hidden="true" /></Button>
              <button type="button" className="cf-fix__chip" aria-pressed={activeEdge === edge} onClick={() => onActiveEdge(edge)}
                title={`${name} edge: , and . nudge it`}>
                <span className="cf-fix__chip-name">{name}</span>
                <span className="cf-fix__time">{fineTimecode(span[edge])}</span>
              </button>
              <Button size="compact-sm" variant="default" className="cf-fix__step" disabled={stepOff} aria-label={`${name} 50 ms later`}
                onClick={() => { onActiveEdge(edge); onNudge(edge, STEP); }}><IconPlus size={14} aria-hidden="true" /></Button>
            </span>
          ))}
          <span className="cf-fix__divider" aria-hidden="true" />
          {narrow ? (
            <EffectMenu row={row} maxHideSec={maxHideSec} opened={menuOpen} onChange={setMenuOpen} disabled={disabled}
              onPick={(letter) => onEffect(letter)} position="top-start"
              target={(
                <Button size="compact-sm" variant="default" className="cf-fix__fx" disabled={disabled}>
                  <span className="cf-fix__fx-in">Effect<IconChevronDown size={14} aria-hidden="true" /></span>
                </Button>
              )} />
          ) : effects.map(([k, label, value]) => (
            <Button key={k} size="compact-sm" variant="default" className="cf-fix__fx" disabled={disabled} aria-pressed={isCurrentEffect(row, value)}
              title={value === 'blur' && blurCaption(row, maxHideSec) ? `${label}: ${blurCaption(row, maxHideSec)}` : undefined}
              onClick={() => onEffect(k.toLowerCase())}>
              <span className="cf-fix__fx-in"><EffectValueIcon value={value} size={14} />{label}<kbd className="cf-keybar__key">{k}</kbd></span>
            </Button>
          ))}
          {canUndoTiming || canReset ? <span className="cf-fix__divider" aria-hidden="true" /> : null}
          {canUndoTiming ? (
            <Button size="compact-sm" variant="subtle" color="gray" className="cf-fix__back" disabled={disabled} onClick={onUndoTiming}
              aria-label="Undo timing change" title="Undo timing change">
              <span className="cf-fix__fx-in"><IconArrowBackUp size={14} aria-hidden="true" />{narrow ? 'Undo' : 'Undo timing change'}</span>
            </Button>
          ) : null}
          {canReset ? (
            <Button size="compact-sm" variant="subtle" color="gray" className="cf-fix__back" disabled={disabled} onClick={onReset}
              aria-label="Back to measured timing" title="Back to measured timing: drop the hand fix">
              <span className="cf-fix__fx-in"><IconRestore size={14} aria-hidden="true" />{narrow ? 'Measured' : 'Back to measured timing'}</span>
            </Button>
          ) : null}
        </div>
      ) : (
        <span className="cf-fix__hint"><kbd className="cf-keybar__key">E</kbd> fix timing or effect · , . nudge · I O mark · drag an edge · wheel zooms</span>
      )}
      {note ? <span className="cf-fix__note" role="status">{note}</span> : null}
    </div>
  );
}

export default FixRow;
