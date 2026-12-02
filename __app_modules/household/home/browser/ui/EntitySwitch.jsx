import { useEffect, useState } from 'react';
import { Switch, Text } from '@mantine/core';

export function EntitySwitch({ entity, onToggle, size }) {
  const checked = entity.stateClass === 'on';
  const pending = Boolean(entity.pending);
  const [failure, setFailure] = useState(null);
  const confirmedFailure = failure?.entityId === entity.id && !pending && entity.stateClass === failure.target;
  // The hook's own device-naming words (a refused command is contradicted by the settle rule) say it already.
  const failureMessage = failure?.entityId === entity.id && !confirmedFailure && !entity.intentWords ? failure.message : null;

  useEffect(() => {
    if (failure && (
      failure.entityId !== entity.id
      || (!pending && entity.stateClass === failure.target)
    )) {
      setFailure(null);
    }
  }, [entity.id, entity.stateClass, failure, pending]);

  return (
    <div className="home-entity-switch">
      <Switch
        checked={checked}
        size={size}
        aria-label={`${entity.name}: turn ${checked ? 'off' : 'on'}`}
        aria-busy={pending || undefined}
        data-pending={pending || undefined}
        onChange={async () => {
          // A press while the last is pending is the opposite of what the switch shows, so
          // it supersedes the earlier command; the switch is never disabled as the pending cue.
          setFailure(null);
          const target = checked ? 'off' : 'on';
          const action = `turn ${target}`;
          const succeeded = await onToggle?.(entity);
          if (succeeded === false) {
            setFailure({ entityId: entity.id, target, message: `Couldn't ${action} ${entity.name}. Try again.` });
          }
        }}
      />
      {pending && <Text size="xs" className="home-entity-switch__pending" role="status">{`Turning ${entity.stateClass}\u2026`}</Text>}
      {entity.intentWords && <Text size="xs" className="home-entity-switch__error" role="status">{entity.intentWords}</Text>}
      {failureMessage && <Text size="xs" className="home-entity-switch__error" role="alert">{failureMessage}</Text>}
    </div>
  );
}
