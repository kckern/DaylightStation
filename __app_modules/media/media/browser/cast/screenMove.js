// frontend/src/modules/Media/cast/screenMove.js
// Move playback from one OTHER screen to another screen or to this device
// (PLACE.9a, RQ-PLACE-13), failure-safe like every move here
// (movePlayback.js): the destination must positively adopt first; only then
// is the source stopped — through its claim, which stops it with
// `intent: "move"` so the people there see "Moved by <this device>" — and
// only if it is still playing the same thing. If the destination does not
// confirm, the source keeps playing and nothing is stopped.
//
// The snapshot is the source's last published state (§9.2) with its spot
// carried forward by the time since it was heard, so the destination picks
// up at the same moment.
//
// Once the claim is OK the source gets a `stop` intent in the per-device
// intent store (peek/intent.js), so every surface showing it (its handle,
// Peek, the fleet) reads "Stopping <screen>…" until its own report says it
// stopped, or "<screen> didn't stop" if it never does (M35). The claim has
// already stopped it (`transport stop`, intent "move"), so the intent sends
// nothing more: its send is a no-op ack. A second stop would be a second
// command and a second note ("Stopped by …" after "Moved by …").
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import { createMoveRequest, executeMove } from "./movePlayback.js";
import { createLocalMoveDestination } from './localMoveDestination.js';
import { createRemoteMoveDestination } from "./remoteMoveDestination.js";
import { reportedSpot } from "./reportedSpot.js";
import mediaLog from "../logging/mediaLog.js";
import { isHubSpeaker, SPEAKER_CONNECT_TIMEOUT_MS } from "./speakerStart.js";
import { CONTROL_SPECS } from "../peek/intentControls.js";

const ACTIVE = new Set(['playing', 'paused', 'buffering']);

function ownerIdentity(snapshot) {
  const owner = snapshot?.meta?.playbackOwner;
  if (!owner || typeof owner.ownerInstanceId !== 'string' || !Number.isInteger(owner.playbackRevision)) return null;
  return { sourceOwnerId: owner.ownerInstanceId, sourceRevision: owner.playbackRevision };
}

function uuid() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch { /* ignore */ }
  return `move-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const ADOPT_OBSERVE_MS = 45_000;

/**
 * A screen that is idle has no playback owner to capture, so the typed
 * hand-off cannot start there. It adopts through the ordinary adopt load
 * instead (§4.7), and counts as adopted only once the screen itself reports
 * the same item (fresh state) — positive evidence, never the HTTP result
 * alone.
 */
export function createLoadAdoptDestination({ deviceId, fleetStore, http = DaylightAPI, observeMs = ADOPT_OBSERVE_MS }) {
  return {
    async adopt(request) {
      const contentId = request.snapshot?.currentItem?.contentId;
      // A hub speaker reports the container it was cast (the album or
      // playlist), not the song, so the moved item's container counts too.
      const containerId = request.snapshot?.currentItem?.containerContentId ?? null;
      const matches = (id) => !!id && (id === contentId || id === containerId);
      const before = fleetStore?.getEntry?.(deviceId)?.snapshot ?? null;
      const adopted = (entry) => {
        const snap = entry?.snapshot;
        return !!snap && !entry.offline && !entry.isStale
          && matches(snap.currentItem?.contentId)
          && ['playing', 'paused', 'buffering'].includes(snap.state)
          && (before?.sessionId == null || snap.sessionId !== before.sessionId
            || !matches(before.currentItem?.contentId));
      };
      let response;
      try {
        response = await http(`api/v1/device/${deviceId}/load`, {
          dispatchId: `${request.operationId}:adopt`, snapshot: request.snapshot, mode: 'adopt',
        }, 'POST');
      } catch (error) {
        return { status: 'uncertain', reason: error?.message ?? 'adopt-not-confirmed' };
      }
      if (response?.ok === false) return { status: 'rejected', reason: response.error ?? 'adopt-refused' };
      if (adopted(fleetStore?.getEntry?.(deviceId))) return { status: 'adopted' };
      return new Promise((resolve) => {
        let done = false;
        const finish = (result) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          unsubscribe?.();
          resolve(result);
        };
        const unsubscribe = fleetStore?.subscribeDevice?.(deviceId, (entry) => {
          if (adopted(entry)) finish({ status: 'adopted' });
        });
        const timer = setTimeout(() => finish({ status: 'uncertain', reason: 'adopt-not-observed' }), observeMs);
      });
    },
  };
}

/**
 * A screen: the typed hand-off when it has an owner to capture, else the adopt
 * load. A hub speaker has no owner to capture (the hand-off only times out,
 * ~5 s, then fails), so it goes straight to the adopt load, which plays the
 * session's container from its current item, and is given the speaker's own
 * connect window to report playing.
 */
export function createScreenMoveDestination({ deviceId, fleetStore, http = DaylightAPI }) {
  const speaker = isHubSpeaker(deviceId);
  const handoff = createRemoteMoveDestination({ deviceId, http });
  const viaLoad = createLoadAdoptDestination({
    deviceId, fleetStore, http, ...(speaker ? { observeMs: SPEAKER_CONNECT_TIMEOUT_MS } : {}),
  });
  return {
    async adopt(request) {
      if (speaker) {
        mediaLog.screenMoveInitiated({ destinationId: deviceId, operationId: request.operationId, path: 'adopt-load' });
        return viaLoad.adopt(request);
      }
      const result = await handoff.adopt(request);
      // An explicit refusal (an idle screen answers INVALID_CAPTURE: there is
      // no owner to hand over to) or a capture that never confirmed started
      // nothing, so the adopt load is safe. An uncertain START is not: it may
      // have started, and is reported as such.
      if (result.status === 'rejected'
        || (result.status === 'uncertain' && result.reason === 'capture-not-confirmed')) {
        mediaLog.screenMoveInitiated({ destinationId: deviceId, operationId: request.operationId, path: 'adopt-load' });
        return viaLoad.adopt(request);
      }
      return result;
    },
  };
}

/**
 * The source of a move, stopped by its claim: show it stopping on every
 * surface until it reports so. Nothing opens when it already reports stopped
 * (the claim answers after the screen stopped; its report can beat the HTTP
 * reply). Returns true when an intent opened.
 */
export function showSourceStopping({ intentStore, sourceId, fleetStore }) {
  if (typeof intentStore?.open !== 'function') return false;
  const snap = fleetStore?.getEntry?.(sourceId)?.snapshot ?? null;
  if (CONTROL_SPECS.stop.read(snap) === true) return false;
  // A play/pause, Next or queue edit still open on the source is older than
  // the move: it ends quietly, not as a refusal once the source stops.
  for (const control of ['playState', 'item', 'queue']) intentStore.reset?.(sourceId, control);
  const opened = intentStore.open(sourceId, 'stop', {
    ...CONTROL_SPECS.stop,
    value: true,
    // The claim already stopped it: acknowledge at once, send nothing.
    send: () => Promise.resolve({ ok: true }),
  });
  Promise.resolve(opened).catch(() => {});
  return true;
}

/**
 * @param {object} opts
 * @param {string} opts.sourceId         the screen playing now
 * @param {string} opts.destinationId    another screen's id, or 'local'
 * @param {object} opts.fleetStore
 * @param {object} [opts.localController]
 * @param {object} [opts.origin]         this device, for the source's note
 * @param {object} [opts.intentStore]    the per-device intent store: the source shows it stopping
 * @returns {Promise<{ ok: boolean, status?, reason?, sourceStopped? , title? }>}
 */
export async function moveScreenPlayback({
  sourceId, destinationId, fleetStore, localController = null, origin = null,
  http = DaylightAPI, operationId = uuid(), now = () => Date.now(),
  destination: destinationOverride = null, intentStore = null,
}) {
  const entry = fleetStore?.getEntry?.(sourceId);
  const published = entry?.snapshot;
  if (!entry || entry.offline || entry.isStale || !published?.currentItem || !ACTIVE.has(published.state)) {
    return { ok: false, reason: 'source-not-playing' };
  }
  if (destinationId === sourceId) return { ok: false, reason: 'same-screen' };
  const snapshot = JSON.parse(JSON.stringify(published));
  const spot = reportedSpot(published, entry.receivedAt, now());
  if (Number.isFinite(spot)) snapshot.position = spot;
  const title = published.currentItem.title ?? null;
  let request;
  try {
    request = createMoveRequest({ operationId, destinationId, snapshot, keepSource: false });
  } catch {
    mediaLog.screenMoveFailed({ sourceId, destinationId, operationId, reason: 'no-owner-identity' });
    return { ok: false, reason: 'no-owner-identity', title };
  }
  mediaLog.screenMoveInitiated({ sourceId, destinationId, operationId, contentId: published.currentItem.contentId, position: Math.round(snapshot.position ?? 0) });

  const destination = destinationOverride ?? (destinationId === 'local'
    ? createLocalMoveDestination({ localController })
    : createScreenMoveDestination({ deviceId: destinationId, fleetStore, http }));
  const source = {
    getIdentity: () => ownerIdentity(fleetStore.getEntry(sourceId)?.snapshot),
    stopIfCurrent: async () => {
      try {
        const claimed = await http(`api/v1/device/${sourceId}/session/claim`, {
          commandId: `${operationId}:claim`, ...(origin ? { origin } : {}),
        }, 'POST');
        if (claimed?.ok !== true) return { ok: false, code: claimed?.code ?? 'claim-refused' };
        const stopping = showSourceStopping({ intentStore, sourceId, fleetStore });
        mediaLog.screenMoveSourceStopping({ sourceId, operationId, intent: stopping });
        return { ok: true };
      } catch (error) {
        return { ok: false, code: error?.message ?? 'claim-failed' };
      }
    },
  };
  const outcome = await executeMove(request, { source, destination });
  if (outcome.status === 'adopted' && outcome.sourceStopped === true) {
    mediaLog.screenMoveSucceeded({ sourceId, destinationId, operationId });
    return { ok: true, ...outcome, title };
  }
  mediaLog.screenMoveFailed({ sourceId, destinationId, operationId, status: outcome.status, reason: outcome.reason ?? null, sourceStopped: outcome.sourceStopped ?? false });
  return { ok: false, ...outcome, reason: outcome.reason ?? outcome.status, title };
}

/** Plain words for why a move did not finish. */
export function moveFailureReason(result) {
  switch (result?.reason) {
    case 'source-not-playing': return 'Nothing is playing there to move';
    case 'no-owner-identity': return "That screen can't hand over its playback yet";
    case 'source-changed': return 'Something else started there first; both screens kept playing';
    case 'same-screen': return 'It is already playing there';
    default:
      if (result?.status === 'adopted') return 'It started at the destination. Could not confirm the source stopped.';
      return 'The new screen did not confirm; the original kept playing';
  }
}

export default moveScreenPlayback;
