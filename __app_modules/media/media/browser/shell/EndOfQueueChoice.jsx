// frontend/src/modules/Media/shell/EndOfQueueChoice.jsx
// What happens when the queue ends — stop, repeat, keep similar things
// playing, or (a screen that can power off) turn the screen off — ONE compact segmented control under the queue showing the current
// choice (STEER.13a, RQ-STEER-19; Now Playing ruling 2026-11-27). The same for
// this device and another screen.
import React, { useContext, useId } from 'react';
import { Text } from '@mantine/core';
import { useSessionControls } from "../controller/useSessionControls.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { MediaRadioOption } from '../shared/MediaRadioOption.jsx';
import { useIntent } from "../peek/useIntent.js";
import { showsIntent, INTENT_SEND_DROPPED, INTENT_DROPPED_WORDS } from "../peek/intent.js";
import "./SessionControls.scss";

export const END_OF_QUEUE_CHOICES = [
  { value: 'stop', label: 'Stop' },
  { value: 'repeat', label: 'Repeat the queue' },
  { value: 'similar', label: 'Keep similar playing' },
  // Only where the screen says it can (controls.endOfQueueModes): a screen with
  // power control. A cast to one starts on this choice.
  { value: 'off', label: 'Turn off' },
];
const BASE_MODES = ['stop', 'repeat', 'similar'];

/** The choices this target offers: its published end modes, or the base three. */
export function endOfQueueChoicesFor(controls) {
  const modes = Array.isArray(controls?.endOfQueueModes) ? controls.endOfQueueModes : BASE_MODES;
  const current = controls?.endOfQueue;
  return END_OF_QUEUE_CHOICES.filter((choice) => modes.includes(choice.value) || choice.value === current);
}

export function endOfQueueStatusText(status) {
  if (!status) return null;
  if (status.code === 'NOTHING_SIMILAR') return status.message ?? 'Nothing similar left';
  if (status.code === 'SIMILAR_ADDED') {
    const n = status.count ?? 0;
    return `Added ${n} similar item${n === 1 ? '' : 's'}${status.title ? `, starting with ${status.title}` : ''}`;
  }
  if (status.code === 'STOPPED_AFTER_CURRENT') return 'Stopped after that one, as asked';
  if (status.code === 'TURNED_OFF') return 'Played through, so the screen was turned off';
  if (status.code === 'TURN_OFF_FAILED') return status.message ?? 'Could not turn the screen off';
  return null;
}

export function EndOfQueueChoice({ target, targetName = null }) {
  const { kind, controls, actions, available, reason } = useSessionControls(target);
  const outcomes = useContext(DispatchContext);
  const radioName = `queue-end-${useId()}`;
  const targetId = kind === 'local' ? 'local' : target?.deviceId ?? null;
  // A screen's choice is an intent (CONTROL_SPECS.endOfQueue): the chosen dot
  // shows at once and stays until the screen publishes it; another choice
  // meanwhile opens a newer intent (never disabled while pending).
  const intent = useIntent(kind === 'local' ? null : targetId, 'endOfQueue');
  const current = (intent?.showIntent ? intent.value : controls?.endOfQueue) ?? 'stop';
  const disabled = !available || !actions;
  const intentAttr = showsIntent(intent?.state) ? intent.state : undefined;
  const cue = intent?.showIntent && intent.state !== 'lost' ? intent.cue : null;
  const words = intent && intent.state !== 'idle' && (intent.state === 'lost' || !intent.showIntent) ? intent.cue : null;

  const choose = async (mode) => {
    if (disabled || mode === current) return;
    mediaLog.nowPlayingEndActionChanged({ target: targetId, from: current, to: mode });
    if (kind !== 'local') mediaLog.sessionControlCommand({ target: targetId, action: 'setEndOfQueue', value: mode });
    let result;
    try {
      result = await actions.setEndOfQueue(mode);
    } catch (error) {
      result = { ok: false, error: error?.code === INTENT_SEND_DROPPED ? INTENT_DROPPED_WORDS : error?.message };
    }
    if (result?.ok === false) {
      if (kind !== 'local') mediaLog.sessionControlFailed({ target: targetId, action: 'setEndOfQueue', code: result.code ?? null, error: result.error ?? null });
      outcomes?.recordLocal?.({
        kind: 'control', phase: 'failed', item: { title: 'what happens when the queue ends' },
        reason: result.error ?? result.code ?? 'The screen did not confirm the change',
        targetId, targetName: kind === 'local' ? null : targetName,
      });
    }
  };

  const status = endOfQueueStatusText(controls?.endOfQueueStatus);
  return (
    <div className="queue-end-choice" data-testid="queue-end-choice">
      <div className="queue-end-row">
      <Text size="sm" className="queue-end-label" id={`queue-end-label-${targetId}`}>When the queue ends</Text>
      <div className="queue-end-options queue-end-segmented" role="radiogroup" aria-labelledby={`queue-end-label-${targetId}`} data-intent={intentAttr}>
        {endOfQueueChoicesFor(controls).map((choice) => (
          <MediaRadioOption
            key={choice.value}
            name={radioName}
            value={choice.value}
            checked={current === choice.value}
            testId={`queue-end-${choice.value}`}
            className="queue-end-option"
            contentClassName="queue-end-option__content"
            disabled={disabled}
            onChange={choose}
          >
            {choice.label}
          </MediaRadioOption>
        ))}
      </div>
      </div>
      {cue && <span className="media-sr-only" role="status" data-testid="queue-end-cue">{cue}</span>}
      {words && <Text size="xs" className="queue-end-status" data-testid="queue-end-words" role="status">{words}</Text>}
      {status && <Text size="xs" className="queue-end-status" data-testid="queue-end-status" role="status">{status}</Text>}
      {disabled && reason && <Text size="xs" className="queue-end-status" data-testid="queue-end-unavailable">{reason}</Text>}
    </div>
  );
}

export default EndOfQueueChoice;
