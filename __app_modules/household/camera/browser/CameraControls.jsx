// frontend/src/modules/CameraFeed/CameraControls.jsx
import { useState, useEffect, useRef, useCallback } from 'react';

import { createSettle } from '@shared-contracts/intent/settle.mjs';
import { createSerializer } from '@shared-contracts/intent/serialize.mjs';
import { deviceWords } from '@shared-contracts/intent/deviceWords.mjs';

import { DaylightAPI } from '../../../../frontend/src/lib/api.mjs';
import { useApiResource } from '../../../../frontend/src/lib/hooks/useApiResource.js';
import { ErrorState, LoadingState, useRetryRegion } from '@/lib/ui';
import { useKeyedSubmission } from '@/lib/ui/useKeyedSubmission.js';

const POLL_MS = 1000;

export default function CameraControls({ cameraId, logger }) {
  const path = `/api/v1/camera/${encodeURIComponent(cameraId)}/controls`;
  const { data, reload, hasResult, loading, error, revalidating } = useApiResource(path, { clearDataOnError: true });
  const [retainRetryRegion, setRetainRetryRegion] = useState(false);
  const [polled, setPolled] = useState(null); // the newest 1 s poll, until the resource itself reads again
  const controls = polled || data?.controls || [];
  const busy = loading || revalidating;
  const { run: runCommand } = useKeyedSubmission();
  const { regionProps, retry } = useRetryRegion(reload, busy);
  const [confirming, setConfirming] = useState(null);
  const timer = useRef(null);
  const [commandError, setCommandError] = useState(null);
  // One settle per control: the button shows the intent ("Turning on...") until a fresh HA
  // reading agrees, polls every second for up to 15 s, then shows the actual with words.
  const settles = useRef(new Map());
  const [, setTick] = useState(0);
  const bump = useCallback(() => setTick(n => n + 1), []);
  const settleFor = (id) => {
    if (!settles.current.has(id)) settles.current.set(id, createSettle());
    return settles.current.get(id);
  };
  // One serializer per control (newest-wins sends, `serialize.mjs`): one POST in flight; a press
  // during it replaces any press still waiting, and one that waited over 5 s is dropped.
  const serializers = useRef(new Map());
  const serializerFor = (id) => {
    if (!serializers.current.has(id)) serializers.current.set(id, createSerializer({ logger }));
    return serializers.current.get(id);
  };
  const views = new Map(controls.map(c => [c.id, settleFor(c.id).view()]));
  const anyOpen = [...views.values()].some(v => v.phase !== 'idle');
  const retryControls = () => {
    setRetainRetryRegion(true);
    return retry();
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  // Feed every reading (the resource's own, and the 1 s poll while an intent is open) to its settle.
  const feed = useCallback((list) => {
    for (const reading of list || []) {
      const settle = settles.current.get(reading.id);
      if (!settle) continue;
      settle.reading({ value: reading.state, startedAt: Date.parse(reading.lastChanged) });
    }
    bump();
  }, [bump]);
  useEffect(() => { setPolled(null); feed(data?.controls); }, [data, feed]);

  useEffect(() => {
    if (!anyOpen) return;
    let stopped = false;
    const timerId = setInterval(async () => {
      try {
        const result = await DaylightAPI(path);
        if (!stopped && result?.controls) { setPolled(result.controls); feed(result.controls); }
      } catch (err) {
        logger.debug?.('controls.pollError', { error: err.message });
        if (!stopped) bump();
      }
    }, POLL_MS);
    return () => { stopped = true; clearInterval(timerId); };
  }, [anyOpen, path, feed, bump, logger]);

  const post = async (ctrl, action) => {
    const result = await DaylightAPI(`${path}/${encodeURIComponent(ctrl.id)}`, { action }, 'POST');
    if (result?.ok === false) throw new Error(result.error || 'Camera control failed');
    logger.info?.('controls.executed', { controlId: ctrl.id, action });
    return result;
  };

  /** The siren trigger: no intent, its own submission gate. */
  async function trigger(ctrl) {
    setCommandError(null);
    try {
      await post(ctrl, 'trigger');
    } catch (err) {
      setCommandError(err.message);
      logger.warn?.('controls.executeError', { controlId: ctrl.id, error: err.message });
    }
  }

  /** An on/off toggle: the intent shows at once; the POST goes through the control's serializer. */
  async function toggle(ctrl, action) {
    setCommandError(null);
    const settle = settleFor(ctrl.id);
    const token = settle.open(action, {
      matches: (t, actual) => actual === t,
      words: (t, _actual, reason) => deviceWords(ctrl.name || ctrl.label, t, reason),
      staleMayClose: true,
    });
    bump();
    let sentAt;
    const result = await serializerFor(ctrl.id).send(() => { sentAt = Date.now(); return post(ctrl, action); }, { controlId: ctrl.id, target: action });
    if (result.outcome === 'sent') settle.accepted(token, sentAt);
    else if (result.outcome !== 'superseded') {
      // A refused or too-late toggle is contradicted at once, with words that name the device.
      const reason = result.outcome === 'dropped' ? result.words : result.error?.message;
      settle.rejected(token, reason);
      logger.warn?.('controls.executeError', { controlId: ctrl.id, outcome: result.outcome, error: reason });
    }
    bump();
  }

  function handleClick(ctrl) {
    if (ctrl.type === 'siren') {
      clearTimeout(timer.current);
      if (confirming === ctrl.id) {
        setConfirming(null);
        runCommand(ctrl.id, () => trigger(ctrl));
      } else {
        setConfirming(ctrl.id);
        timer.current = setTimeout(() => setConfirming(null), 3000);
      }
    } else {
      // The target comes from what the button shows (the intent while one is open); the same
      // target as the open intent is not sent again, a different one supersedes it.
      const view = views.get(ctrl.id);
      const shown = view?.phase === 'pending' ? view.target : ctrl.state;
      const target = shown === 'on' ? 'off' : 'on';
      if (view?.phase === 'pending' && view.target === target) return;
      // No submission gate: the intent shows at once and the serializer orders the POSTs, so a
      // press during an in-flight POST is sent after it (only the newest waiting press).
      toggle(ctrl, target);
    }
  }

  if (!controls.length && !loading && !error && !commandError && !retainRetryRegion) return null;

  return (
    <div className="camera-viewport__controls" role="region" aria-label="Camera controls" {...regionProps}>
      {!hasResult && loading && <LoadingState label="camera controls" rows={1} />}
      {error && <ErrorState error={error} onRetry={retryControls} label="Camera controls" />}
      {commandError && <span role="alert">{commandError}</span>}
      {controls.map(ctrl => {
        const view = views.get(ctrl.id);
        const pending = view?.phase === 'pending';
        const shownState = pending ? view.target : ctrl.state;
        return (
          <span key={ctrl.id} className="camera-viewport__control">
            <button
              className={`camera-viewport__control-btn camera-viewport__control-btn--${ctrl.type} ${shownState === 'on' ? 'active' : ''} ${pending ? 'pending' : ''} ${confirming === ctrl.id ? 'confirming' : ''}`}
              onClick={() => handleClick(ctrl)}
              aria-busy={pending || undefined}
              aria-label={confirming === ctrl.id ? `Confirm ${ctrl.label}` : ctrl.label}
              title={ctrl.label}
            >
              {ctrl.type === 'light' ? '\u{1F4A1}' : '\u{1F514}'}
              {confirming === ctrl.id && <span className="camera-viewport__confirm-label">Confirm?</span>}
              {pending && <span className="camera-viewport__pending-label">{`Turning ${view.target}\u2026`}</span>}
            </button>
            {view?.phase === 'contradicted' && <span role="status" className="camera-viewport__control-words">{view.words}</span>}
          </span>
        );
      })}
    </div>
  );
}
