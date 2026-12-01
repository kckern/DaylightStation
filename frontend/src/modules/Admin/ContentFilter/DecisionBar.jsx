import { forwardRef } from 'react';
import { usePendingMark } from './markStore.js';
import { Button, Menu } from '@mantine/core';
import { IconArrowBackUp, IconChevronDown, IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { plays } from './reviewScope.js';

/**
 * The card's one decision bar (owner, 2026-12-01: three verbs, not six buttons). Left to right:
 * Undo (a labelled tool) and More (Redo, Refine) | Let it play, Fix it, Keep it filtered | the part's
 * place in the list, with Previous and Next. Only Keep it filtered is ever filled, and only while the
 * part has no verdict; nothing here carries a ring, a check or a second colour.
 */
export const Key = ({ k }) => <kbd className="cf-keybar__key">{k}</kbd>;

/** A button that shows its key. */
const ROLE_VARIANT = { primary: 'filled', secondary: 'outline', tool: 'subtle' };
export const KeyButton = forwardRef(function KeyButton({ k, role, variant, icon = null, iconEnd = null, className = '', children, ...rest }, ref) {
  return (
    <Button ref={ref} size="sm" variant={variant ?? (role ? ROLE_VARIANT[role] : undefined)}
      className={`cf-card-part__btn ${role ? `is-${role}` : ''} ${rest.color === 'gray' ? 'is-gray' : ''} ${className}`} {...rest}>
      <span className="cf-card__btn">{icon}<span className="cf-card__btn-label">{children}</span>{k ? <> <Key k={k} /></> : null}{iconEnd}</span>
    </Button>
  );
});

export function DecisionBar({ row, stage = 'review', verdict = null, locked = false, busy = false, original = false, canUndo = false,
  position = null, fixOpen = false, refine = null, handlers = {} }) {
  const refineButton = refine?.show ? (
    <KeyButton k="R" role={refine.primary ? 'primary' : 'secondary'} color="gray" disabled={locked} onClick={handlers.refine}>{refine.label}</KeyButton>
  ) : null;
  const verbs = stage !== 'refine' && !plays(row);
  const markPending = usePendingMark() != null;
  const primary = !verdict && !original && !markPending;
  return (
    <div className="cf-decide" role="toolbar" aria-label="Decide">
      {canUndo ? (
        <KeyButton k="U" role="tool" color="gray" className="cf-decide__undo" icon={<IconArrowBackUp size={16} aria-hidden="true" />} title="Undo the last verdict (U)" disabled={busy} onClick={handlers.undo}>Undo</KeyButton>
      ) : null}
      {verbs ? (
        <Menu position="top-start" withinPortal>
          <Menu.Target>
            <KeyButton role="tool" color="gray" aria-label="More for this part">More <IconChevronDown size={14} aria-hidden="true" /></KeyButton>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item disabled={locked} rightSection={<Key k="D" />} onClick={handlers.redo}>Redo…</Menu.Item>
            {refine?.show ? <Menu.Item disabled={locked} rightSection={<Key k="R" />} onClick={handlers.refine}>{refine.label}</Menu.Item> : null}
          </Menu.Dropdown>
        </Menu>
      ) : stage === 'refine' ? refineButton : null}
      <span className="cf-decide__spacer" />
      {verbs ? (
        <>
          <KeyButton k="L" role="secondary" color="gray" disabled={locked || busy} title={busy ? 'Let it play waits until the refine finishes' : undefined} onClick={() => handlers.verdict?.('remove')}>Let it play</KeyButton>
          <KeyButton k="E" role="secondary" color="gray" aria-pressed={fixOpen} disabled={busy} title="E again: switch In / Out · Esc closes" onClick={handlers.fix}>Fix it</KeyButton>
          <KeyButton k="F" role={primary && stage !== 'refine' ? 'primary' : 'secondary'} color={primary ? undefined : 'gray'} disabled={locked} onClick={() => handlers.verdict?.('approve')}>Keep it filtered</KeyButton>
        </>
      ) : null}
      <span className="cf-decide__divider" aria-hidden="true" />
      <KeyButton role="tool" color="gray" disabled={!position || position.index <= 0} title="Page Up" icon={<IconChevronLeft size={16} aria-hidden="true" />} onClick={handlers.prev}>Previous</KeyButton>
      <span className="cf-decide__where" aria-label={position ? `Part ${position.index + 1} of ${position.total}` : 'Not in this list'}>
        {position ? `${position.index + 1} of ${position.total}` : '–'}
      </span>
      <KeyButton role="tool" color="gray" disabled={Boolean(position) && position.index >= position.total - 1} title="Page Down" iconEnd={<IconChevronRight size={16} aria-hidden="true" />} onClick={handlers.next}>Next</KeyButton>
    </div>
  );
}

export default DecisionBar;
