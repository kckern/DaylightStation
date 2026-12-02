import { useCallback } from 'react';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import { wsService } from '../../../../../frontend/src/services/WebSocketService.js';
import { useWebSocketSubscription } from '../../../../../frontend/src/hooks/useWebSocket.js';
import { launchIntent } from '../../../../../frontend/src/lib/fkb.js';
import { KIOSK_DEVICE_ID } from './kioskDeviceIdentity.js';
import getLogger from '../../../../../frontend/src/lib/logging/Logger.js';

export const KIOSK_LAUNCH_TOPIC = 'kiosk.launch';
export const KIOSK_LAUNCH_RESULT_TOPIC = 'kiosk.launch.result';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'kiosk-launch-command' });
  return _logger;
}

/**
 * useKioskLaunchCommand — run a parent-initiated app launch on THIS tablet.
 *
 * A parent picks a game in the admin UI; that publishes `kiosk.launch` on the
 * event bus, the backend relays it (see __backend/src/0_system/eventbus/
 * kioskLaunchRelay.mjs), and this hook performs the launch in-page.
 *
 * It has to happen in-page: passing intent extras (RetroArch's ROM/LIBRETRO)
 * requires FKB's `fully.startIntent`, which only exists inside the kiosk
 * WebView. The backend cannot reach it from outside.
 *
 * Device targeting is enforced HERE, not by the bus. Frontend subscriptions sync
 * to the server as '*', so every kiosk sees every relayed message — without the
 * identity guard, one parent click would launch on every tablet at once. Same
 * reasoning as the screensaver's `isThisDevice` gate in PianoApp.
 *
 * DoNow reachability (spec §5, surface `piano-kiosk`) adds a SECOND arm here:
 * a `{ type: 'piano.launch', deviceId, contentId }` message (same
 * `kiosk.launch` relay, same device-identity guard below) opens a piece of
 * piano content instead of launching a RetroArch ROM. It is handled in THIS
 * hook (not a sibling) because the device-identity guard and the
 * `kiosk.launch` subscription already live here and must not diverge.
 *
 * v1 boundary: the wire payload carries only a bare `contentId` (e.g.
 * `hymn:12`) with no mode/kind discriminator, and each piano mode
 * (Videos/Music/SheetMusic/…) opens content through its OWN bespoke route
 * shape with no single reachable "open by contentId" resolver (confirmed by
 * reading `PianoMenu.jsx`, `usePianoList.js`, and the mode components). This
 * hook itself stays agnostic and NEVER guesses — it just calls the injected
 * `onPianoOpen(contentId)` callback when one is provided, or logs a
 * structured warn and no-ops when it isn't.
 *
 * In production (`PianoApp.jsx`'s `KioskLaunchListener`) `onPianoOpen` IS
 * wired, via `pianoContentOpen.js`'s `openPianoContent` — which resolves ONE
 * reachable slice: a contentId carrying an explicit `source:localId` shape
 * (e.g. `hymn:12`) opens directly through SheetMusic's `sheetmusic/view/*`
 * route (SheetMusic needs no extra lookup for a bare id). Anything else
 * (Videos/Music/… content ids, or a bare colon-less legacy id) still has no
 * resolver and warns + no-ops there. So: piano-kiosk IS registrable/reachable
 * for sheet-music content ids today; other content kinds remain the v1
 * boundary. See `ops:docs/superpowers/plans/2026-07-30-donow-and-agenda-preview.md`
 * Task 9/13 — Task 13 should default-register `piano-kiosk` on this basis,
 * with curriculum validation scoped to the reachable (sheet-music) shape.
 *
 * @param {Object}   [opts]
 * @param {string}   [opts.deviceId]  - this client's identity (defaults to KIOSK_DEVICE_ID)
 * @param {string[]} [opts.allow]     - override the fetched allowlist (tests); null = fetch it
 * @param {boolean}  [opts.enabled]   - false makes the hook inert
 * @param {(contentId: string) => void} [opts.onPianoOpen] - open piano content
 *   the same way a menu tap would; absent = warn + no-op (the v1 boundary above)
 */
// The admin tags a launch with an `attemptId`; echo it so the admin can tell this result from a
// late one belonging to an earlier attempt. Absent on commands from older senders.
const attemptEcho = (msg) => (msg?.attemptId !== undefined ? { attemptId: msg.attemptId } : {});

export function useKioskLaunchCommand({
  deviceId = KIOSK_DEVICE_ID,
  allow = null,
  enabled = true,
  onPianoOpen = null,
  onPianoCourseOpen = null
} = {}) {
  // Resolved per launch rather than cached at mount: a parent who edits the
  // allowlist expects the next launch to honor it, and the kiosk can sit for
  // days between launches.
  const resolveAllow = useCallback(async () => {
    if (Array.isArray(allow)) return allow;
    try {
      const res = await DaylightAPI('api/v1/content/launch-targets/retroarch');
      const mine = (res?.targets || []).find((t) => t.deviceId === deviceId);
      return mine ? mine.allow : null;
    } catch (err) {
      logger().error('allowlist-fetch-failed', { deviceId, error: err?.message });
      return null;
    }
  }, [allow, deviceId]);

  const publishResult = useCallback((payload) => {
    try {
      wsService.send({ topic: KIOSK_LAUNCH_RESULT_TOPIC, deviceId, ...payload });
    } catch (err) {
      // A missing result is a UI inconvenience, never a reason to fail a launch
      // that may already have happened.
      logger().warn('result-publish-failed', { error: err?.message });
    }
  }, [deviceId]);

  const handle = useCallback(async (msg) => {
    if (!enabled) return;
    // Not addressed to this tablet — the common case on a multi-kiosk bus.
    if (!deviceId || msg.deviceId !== deviceId) {
      logger().debug('ignored-other-device', { target: msg?.deviceId, self: deviceId });
      return;
    }

    if (msg.type === 'piano.course-lesson.launch') {
      logger().info('piano-course-launch-received', {
        learnerId: msg.learnerId, courseId: msg.courseId, lessonId: msg.lessonId, deviceId,
      });
      if (typeof onPianoCourseOpen === 'function') onPianoCourseOpen({
        learnerId: msg.learnerId,
        courseId: msg.courseId,
        courseTitle: msg.courseTitle ?? null,
        unitId: msg.unitId ?? null,
        unitTitle: msg.unitTitle ?? null,
        lessonId: msg.lessonId,
        lessonTitle: msg.lessonTitle ?? null,
      });
      else logger().warn('piano-course-content-open-unreachable', { deviceId });
      return;
    }

    const contentId = msg?.contentId;
    if (!contentId) return;

    // piano.launch is a DIFFERENT arm entirely — open piano content, never a
    // RetroArch intent. Branches out before the allowlist/intent machinery
    // below, which is retroarch-only.
    if (msg.type === 'piano.launch') {
      // Optional `play` hint ('listen' | 'learn' | 'polish' | 'perform'):
      // "load this score AND start it" — the remote-play arm added 2026-08-23
      // so the event bus can not just open sheet music but perform it.
      const play = typeof msg.play === 'string' ? msg.play : null;
      logger().info('piano-launch-received', { contentId, deviceId, play });
      if (typeof onPianoOpen === 'function') {
        onPianoOpen(contentId, { play });
      } else {
        // The v1 boundary (see doc comment above): no reachable resolver from
        // a bare contentId to a specific mode's route, so refuse to guess.
        logger().warn('piano-launch-content-open-unreachable', { contentId, deviceId });
      }
      return;
    }

    // Re-check the allowlist on receipt. Admin filters too, but a stale admin
    // tab holds a stale list, and launching an unlisted title is what creates a
    // second divergent save on a device that has no save-sync.
    //
    // Fail CLOSED: an unreadable or unconfigured allowlist refuses the launch.
    // The failure mode we are guarding against is irreversible — two divergent
    // .srm files cannot be reconciled — so "launch nothing" beats "launch
    // anything" when we don't know what is permitted.
    const list = await resolveAllow();
    if (!Array.isArray(list) || !list.includes(contentId)) {
      logger().warn('refused-not-allowed', {
        contentId,
        deviceId,
        configured: Array.isArray(list) ? list.length : null
      });
      publishResult({ contentId, ...attemptEcho(msg), ok: false, error: 'not_allowed' });
      return;
    }

    logger().info('launch-requested', { contentId, deviceId });

    let target;
    let params;
    try {
      const intent = await DaylightAPI(`api/v1/launch/intent/${contentId}`);
      target = intent?.target;
      params = intent?.params || {};
    } catch (err) {
      logger().error('intent-resolve-failed', { contentId, error: err?.message });
      publishResult({ contentId, ...attemptEcho(msg), ok: false, error: 'intent_resolve_failed' });
      return;
    }

    // `target` is "package/activity" as built by the content adapter.
    const slash = typeof target === 'string' ? target.indexOf('/') : -1;
    if (slash <= 0) {
      logger().error('intent-target-malformed', { contentId, target });
      publishResult({ contentId, ...attemptEcho(msg), ok: false, error: 'target_malformed' });
      return;
    }

    const launched = launchIntent(target.slice(0, slash), target.slice(slash + 1), params);
    if (!launched) {
      // FKB absent (a laptop tab) or the URI was rejected.
      logger().error('launch-failed', { contentId, target });
      publishResult({ contentId, ...attemptEcho(msg), ok: false, error: 'fkb_unavailable' });
      return;
    }

    logger().info('launch-dispatched', { contentId, target });
    publishResult({ contentId, ...attemptEcho(msg), ok: true });
  }, [enabled, deviceId, resolveAllow, publishResult, onPianoOpen, onPianoCourseOpen]);

  useWebSocketSubscription(KIOSK_LAUNCH_TOPIC, handle, [handle]);
}

export default useKioskLaunchCommand;
