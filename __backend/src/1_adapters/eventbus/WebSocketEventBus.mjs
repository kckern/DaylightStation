/**
 * WebSocketEventBus - WebSocket implementation of IEventBus
 *
 * Full event bus with WebSocket server for external clients.
 * Handles:
 * - Internal pub/sub for in-process handlers
 * - WebSocket server for browser/external clients
 * - Topic-based subscriptions with wildcard support
 * - Client connection/disconnection management
 * - Incoming message routing
 *
 * @module infrastructure/eventbus
 */

import { WebSocketServer } from 'ws';
import { nowTs, nowTs24 } from '#system/utils/index.mjs';
import crypto from 'crypto';
import { originAllowList, webSocketOriginRefusal } from '#system/http/middleware/crossSiteGuard.mjs';
import { parseDeviceTopic, PLAYBACK_STATE_TOPIC, ARCADE_SESSIONS_TOPIC, HOMELINE_CALL_TOPIC_PREFIX } from '#shared-contracts/media/topics.mjs';
import {
  buildDeviceStateBroadcast,
  validateCommandEnvelope,
} from '#shared-contracts/media/envelopes.mjs';
import { createBroadcastLogWindow } from './broadcastLogWindow.mjs';

// client-control:<clientId> topic prefix — delivered per connection identity.
const CLIENT_CONTROL_PREFIX = 'client-control:';
const CLIENT_ACK_PREFIX = 'client-ack:';

// Topics deliberately broadcast for documented external consumers, whose
// subscriber is a frontend hook that mounts/unmounts with the page rather
// than living for the app's lifetime — so at any given broadcast, NO client
// may currently be connected/subscribed, and NO backend module ever calls
// `.subscribe()` on them internally either. Without this list, the "legacy
// topics" branch below reads that as "nobody knows this topic" and logs
// `bus.topic.unknown` on every publish. These two are known; genuinely
// unknown topics (typos, orphaned publishes) must still warn.
const KNOWN_UNCONNECTED_TOPICS = new Set([
  // StateGatesEventBusPublisher.mjs — state-gates assertion/retraction/
  // correction events. Consumed by frontend/src/modules/School/status/
  // AgendaStatusBoard.jsx and frontend/src/modules/Piano/PianoKiosk/
  // useSchoolGameAccess.js via useWebSocketSubscription('state-gates', ...).
  'state-gates',
  'school', // Retained book-scan intentions may arrive before the Portal subscribes.
  // app.mjs's shutdown notifier (`notifier.publishState`) — central kiosk
  // lock/unlock state. Consumed by frontend/src/hooks/useShutdownLock.js via
  // wsService.subscribe('shutdown.state', ...).
  'shutdown.state',
  'fitness.transport.health', // Sensor bridge diagnostics; consumed only by fitness transport monitoring.
  ARCADE_SESSIONS_TOPIC,
]);

/**
 * True if `topic` is a documented topic this bus intentionally broadcasts,
 * even when no subscriber (internal or WS client) happens to be present at
 * broadcast time. Used to suppress `bus.topic.unknown` noise for topics that
 * are real, not vestigial — see KNOWN_UNCONNECTED_TOPICS above for why.
 *
 * @param {string} topic
 * @returns {boolean}
 */
export function isKnownTopic(topic) {
  return KNOWN_UNCONNECTED_TOPICS.has(topic);
}

// Consecutive missed pongs before a client is terminated. This used to be an
// implicit 1 — a SINGLE lost ping or pong frame killed the connection. Fine for
// a browser on good WiFi; brutal for an embedded relay on a marginal link, and
// the ESP32 relays flapped ~29 times a day because of it (2026-08-25). At 3 x
// the 30s sweep a client has ~90s, which is deliberately LONGER than the
// clients' own heartbeat detection (~60s) so a healthy-but-lossy device
// notices and reconnects itself rather than being culled mid-scan.
const STALE_PONG_MISSES = 3;

/**
 * @typedef {import('#system/eventbus/IEventBus.mjs').ClientMeta} ClientMeta
 */

export class WebSocketEventBus {
  #wss = null;
  #httpServer = null;
  #path;
  #logger;
  #allowedOrigins;
  #observeUpgrade;
  #running = false;
  #pingInterval = null;
  #broadcastLog;

  // Internal pub/sub
  #subscribers = new Map(); // topic -> handler[]

  // Pattern-matched subscribers (run on every publish). Each entry is
  // `{ predicate: (topic) => bool, handler: (payload, topic) => void }`.
  #patternSubscribers = [];

  // External client tracking
  #clients = new Map(); // clientId -> { ws, meta }

  // A kiosk publishes its generic screen state while the server independently
  // projects a durable play session for the same device. The arcade-game-session
  // projection is authoritative until it publishes idle; lower-authority
  // heartbeats are suppressed so the Fleet never flickers back to idle mid-game.
  #arcadeGameSessionAuthority = new Set();

  // Event handlers
  #connectionHandlers = [];
  #disconnectionHandlers = [];
  #messageHandlers = [];
  #subscriptionHandlers = [];
  #subscriptionAuthorizer = null;
  #messageAuthorizer = null;

  // Metrics
  #metrics = {
    startedAt: null,
    messagesPublished: 0,
    messagesBroadcast: 0,
    clientsConnected: 0,
    clientsDisconnected: 0
  };

  // Optional DeviceLivenessService used for last-snapshot replay on subscribe
  #livenessService = null;

  // Optional DeviceStartStatusService used for device-start:<id> replay
  // (RQ-HOUSE-04: a house view opened late still sees the last start/failure).
  #startStatusService = null;

  /**
   * @param {Object} [options]
   * @param {string} [options.path='/ws'] - WebSocket path
   * @param {Object} [options.logger] - Logger instance
   * @param {Object} [options.livenessService] - DeviceLivenessService for snapshot replay
   * @param {Set<string>|string[]} [options.allowedOrigins] - Other sites' pages allowed to
   *   connect (`http.allowed_origins`); every other web page must be this app's own.
   */
  constructor(options = {}) {
    this.#path = options.path || '/ws';
    // `module: eventbus`: 1.24M lines a week had no module at all.
    this.#logger = options.logger?.child ? options.logger.child({ module: 'eventbus' }) : (options.logger || console);
    this.#broadcastLog = createBroadcastLogWindow({ logger: this.#logger });
    this.#allowedOrigins = options.allowedOrigins instanceof Set
      ? options.allowedOrigins
      : originAllowList(options.allowedOrigins || [], { logger: this.#logger });
    this.#livenessService = options.livenessService || null;
    this.#observeUpgrade = options.observeUpgrade;
  }

  /**
   * Inject or replace the DeviceLivenessService (used for snapshot replay).
   * Lets bootstrap wire the service after both are constructed.
   * @param {Object|null} svc
   */
  setLivenessService(svc) {
    this.#livenessService = svc || null;
  }

  /**
   * Inject the DeviceStartStatusService ({ get(id), knownDeviceIds() }) used
   * to replay `device-start:<id>` to new subscribers.
   * @param {Object|null} svc
   */
  setStartStatusService(svc) {
    this.#startStatusService = svc || null;
  }

  /**
   * @returns {Object|null}
   */
  getLivenessService() {
    return this.#livenessService;
  }

  /**
   * Test seam: replace the client pool with a custom Map-like. Only for tests.
   * Accepts a Map where values are `{ ws, meta }`.
   * @param {Map} clients
   */
  _testSetClientPool(clients) {
    this.#clients = clients;
  }

  /**
   * Test seam: force the WebSocket server reference to a truthy value so
   * broadcast() doesn't short-circuit on missing server. Only for tests.
   */
  _testSetServerAttached() {
    if (!this.#wss) this.#wss = /** @type {any} */ ({ __test: true });
  }

  // ===========================================================================
  // Lifecycle
  // ===========================================================================

  /**
   * Start the WebSocket server
   * @param {Object} server - HTTP server to attach to
   */
  async start(server) {
    if (this.#running) {
      this.#logger.warn?.('eventbus.already_running');
      return;
    }

    this.#httpServer = server;
    // A page on another site may not connect: it would read every broadcast
    // and could send client messages. __docs/reference/core/network-exposure.md.
    this.#wss = new WebSocketServer({
      server,
      path: this.#path,
      verifyClient: (info, accept) => {
        this.#observeUpgrade?.({ host: info.req.headers.host, ingress: 'websocket' });
        accept(...this.#verifyOrigin(info.req));
      },
    });
    this.#running = true;
    this.#metrics.startedAt = Date.now();

    this.#logger.info?.('eventbus.started', { path: this.#path });

    this.#wss.on('connection', (ws, req) => this.#handleConnection(ws, req));
    this.#wss.on('error', (err) => {
      this.#logger.error?.('eventbus.server_error', { error: err.message });
    });

    // Keep connections alive on two channels every 30s:
    //  - A protocol-level ping/pong for OUR stale detection (browser auto-pongs;
    //    if no pong arrived since the last ping the connection is dead → terminate).
    //  - An application-level `heartbeat` message so the CLIENT can detect liveness.
    //    Browsers never surface protocol ping frames to JS, so the frontend's
    //    `_lastMessageAt` watchdog (WebSocketService._startStaleCheck) only advances
    //    on real onmessage events. Without this app-level beat, an idle client (no
    //    broadcasts to consume) sees no traffic for >45s and force-closes a perfectly
    //    healthy socket every ~60s. This heartbeat resets that watchdog.
    this.#pingInterval = setInterval(() => {
      // The broadcast summary rides this tick so a quiet bus still flushes.
      this.#broadcastLog.flushIfDue();
      const beat = JSON.stringify({ type: 'heartbeat', ts: Date.now() });
      for (const [clientId, { ws }] of this.#clients) {
        if (ws._wsPongReceived === false) {
          ws._wsPongMisses = (ws._wsPongMisses || 0) + 1;
          if (ws._wsPongMisses >= STALE_PONG_MISSES) {
            // No pong across STALE_PONG_MISSES consecutive sweeps — really gone.
            this.#logger.warn?.('eventbus.client_stale', {
              clientId, misses: ws._wsPongMisses,
            });
            ws.terminate();
            continue;
          }
          // One or two misses is a lossy link, not a dead peer. Logged so a
          // chronically flapping device is visible BEFORE it starts losing
          // data — the OMR relay had been missing pongs for weeks with nothing
          // recording it, because only the terminal event was ever logged.
          this.#logger.debug?.('eventbus.client_pong_missed', {
            clientId, misses: ws._wsPongMisses, of: STALE_PONG_MISSES,
          });
        }
        ws._wsPongReceived = false;
        ws.ping();
        if (ws.readyState === ws.OPEN) ws.send(beat);
      }
    }, 30000);
  }

  /** `[true]`, or `[false, 403, reason]` for verifyClient. */
  #verifyOrigin(req) {
    const reason = webSocketOriginRefusal(req, this.#allowedOrigins);
    if (!reason) return [true];
    const data = {
      origin: req?.headers?.origin ?? null,
      secFetchSite: req?.headers?.['sec-fetch-site'] ?? null,
      host: req?.headers?.host ?? null,
      ip: req?.socket?.remoteAddress ?? null,
      reason,
    };
    if (this.#logger.sampled) this.#logger.sampled('security.ws-origin-refused', data, { maxPerMinute: 20, aggregate: true, level: 'warn' });
    else this.#logger.warn?.('security.ws-origin-refused', data);
    return [false, 403, 'Forbidden'];
  }

  /**
   * Stop the WebSocket server
   */
  async stop() {
    if (!this.#running) return;

    this.#logger.info?.('eventbus.stopping');

    this.#broadcastLog.flush();

    // Stop ping interval
    if (this.#pingInterval) {
      clearInterval(this.#pingInterval);
      this.#pingInterval = null;
    }

    // Close all client connections
    for (const [clientId, { ws }] of this.#clients) {
      try {
        ws.close();
      } catch (e) {
        // Ignore close errors
      }
    }
    this.#clients.clear();

    // Close the server
    if (this.#wss) {
      this.#wss.close();
      this.#wss = null;
    }

    this.#running = false;
    this.#logger.info?.('eventbus.stopped');
  }

  /**
   * Restart the WebSocket server
   */
  async restart() {
    await this.stop();
    if (this.#httpServer) {
      await this.start(this.#httpServer);
    }
  }

  /**
   * Check if the event bus is running
   * @returns {boolean}
   */
  isRunning() {
    return this.#running;
  }

  // ===========================================================================
  // Internal Pub/Sub
  // ===========================================================================

  /**
   * Publish event to internal subscribers only
   * @param {string} topic - Event topic
   * @param {Object} payload - Event payload
   */
  publish(topic, payload) {
    this.#metrics.messagesPublished++;
    const handlers = this.#subscribers.get(topic) || [];

    for (const handler of handlers) {
      try {
        handler(payload, topic);
      } catch (err) {
        this.#logger.error?.('eventbus.handler_error', { topic, error: err.message });
      }
    }

    // Pattern subscribers run on every publish (e.g. DeviceLivenessService
    // listening to all device-state:* topics).
    for (const { predicate, handler } of this.#patternSubscribers) {
      let match = false;
      try {
        match = !!predicate(topic);
      } catch (err) {
        this.#logger.error?.('eventbus.pattern_predicate_error', { topic, error: err.message });
        continue;
      }
      if (!match) continue;
      try {
        handler(payload, topic);
      } catch (err) {
        this.#logger.error?.('eventbus.pattern_handler_error', { topic, error: err.message });
      }
    }
  }

  /**
   * Subscribe to any topic matching a predicate. Predicate receives the
   * topic string; return true to deliver. Use sparingly — pattern
   * subscribers run on every publish.
   *
   * @param {(topic: string) => boolean} predicate
   * @param {(payload: object, topic: string) => void} handler
   * @returns {Function} Unsubscribe function
   */
  subscribePattern(predicate, handler) {
    const entry = { predicate, handler };
    this.#patternSubscribers.push(entry);
    return () => {
      const idx = this.#patternSubscribers.indexOf(entry);
      if (idx !== -1) this.#patternSubscribers.splice(idx, 1);
    };
  }

  /**
   * Subscribe to internal events
   * @param {string} topic - Topic to subscribe to
   * @param {Function} handler - Handler function (payload, topic) => void
   * @returns {Function} Unsubscribe function
   */
  subscribe(topic, handler) {
    if (!this.#subscribers.has(topic)) {
      this.#subscribers.set(topic, []);
    }
    this.#subscribers.get(topic).push(handler);

    return () => this.unsubscribe(topic, handler);
  }

  /**
   * Unsubscribe from internal events
   * @param {string} topic - Topic
   * @param {Function} handler - Handler to remove
   */
  unsubscribe(topic, handler) {
    const handlers = this.#subscribers.get(topic);
    if (handlers) {
      const index = handlers.indexOf(handler);
      if (index !== -1) {
        handlers.splice(index, 1);
      }
    }
  }

  // ===========================================================================
  // External Broadcast
  // ===========================================================================

  /**
   * Broadcast event to external clients and publish internally.
   *
   * Routing rules:
   * - `device-state:<id>`, `device-ack:<id>`, `homeline:<id>`: deliver only to
   *   subscribers of that exact topic (or wildcard).
   * - `screen:<id>`: deliver only to the WS client identified as that device;
   *   if connection identity isn't tracked (current state; Task 4.1 adds it),
   *   fall back to subscribers of that exact topic.
   * - `client-control:<clientId>`: deliver only to the WS connection
   *   identified as that clientId. Identity is not yet tracked (Task 4.1),
   *   so this currently logs a warn and drops.
   * - `playback_state` (broadcast): deliver to all subscribers of that topic
   *   or to wildcard subscribers.
   * - Unknown topic prefixes with no internal subscribers: log
   *   `bus.topic.unknown` and drop external delivery. Legacy topics that
   *   already have internal subscribers continue to deliver to wildcard
   *   subscribers for backward compatibility. Topics in
   *   KNOWN_UNCONNECTED_TOPICS (see `isKnownTopic`) are exempt from the warn
   *   even with zero current subscribers — their consumer is a frontend hook
   *   that isn't always mounted, not a missing/typo'd topic.
   *
   * @param {string} topic - Event topic
   * @param {Object} payload - Event payload
   */
  broadcast(topic, payload) {
    const parsed = parseDeviceTopic(topic);
    if (parsed?.kind === 'device-state') {
      const snapshot = payload?.snapshot ?? payload;
      const authority = snapshot?.meta?.authority;
      const state = snapshot?.state ?? null;
      if (authority === 'arcade-session') {
        if (state === 'idle' || state === 'stopped') {
          this.#arcadeGameSessionAuthority.delete(parsed.deviceId);
        } else {
          this.#arcadeGameSessionAuthority.add(parsed.deviceId);
        }
      } else if (this.#arcadeGameSessionAuthority.has(parsed.deviceId)) {
        this.#logger.debug?.('eventbus.device_state.suppressed_lower_authority', {
          deviceId: parsed.deviceId,
          state,
          reason: payload?.reason ?? null,
        });
        return 0;
      }
    }

    // Publish internally first (always — internal handlers are topic-exact).
    this.publish(topic, payload);

    // Broadcast to WebSocket clients
    if (!this.#wss) {
      this.#logger.warn?.('eventbus.broadcast.no_server');
      return;
    }

    this.#metrics.messagesBroadcast++;

    const message = {
      timestamp: nowTs(),
      ...payload,
      // The broadcast route is authoritative. Inbound envelopes can retain
      // their bare ingress topic (for example `device-ack`), but cannot
      // rewrite a routed wire topic such as `device-ack:<deviceId>`.
      topic,
    };
    const msg = JSON.stringify(message);

    // Call signaling is capability-protected and exact-topic only. Wildcard
    // subscribers must never observe SDP/candidate/control envelopes.
    if (typeof topic === 'string' && topic.startsWith(HOMELINE_CALL_TOPIC_PREFIX)) {
      let sentCount = 0;
      for (const [clientId, { ws, meta }] of this.#clients) {
        if (ws.readyState !== ws.OPEN || !meta.subscriptions.has(topic)) continue;
        if (this.#subscriptionAuthorizer && !this.#subscriptionAuthorizer(clientId, topic)) continue;
        ws.send(msg); sentCount++;
      }
      this.#logger.debug?.('eventbus.broadcast.homeline-call', { topic, sentCount });
      return sentCount;
    }

    // Per-device topics: deliver to that device's topic subscribers only.
    if (parsed) {
      const { kind } = parsed;
      let sentCount = 0;

      if (kind === 'screen') {
        // Prefer direct delivery to the identified connection (Task 4.1).
        // Until connection identity is tracked, fall back to topic
        // subscribers — INCLUDING wildcard: screens subscribe via predicate
        // filters, which the frontend WebSocketService syncs to the server
        // as '*', never as the exact `screen:<id>` topic. Excluding wildcard
        // made every SessionControlService command (transport/pause/stop)
        // structurally undeliverable — 5s DEVICE_REFUSED on all remote
        // control. Screens drop envelopes whose targetDevice isn't theirs
        // (useScreenCommands guardrails), so wildcard delivery is safe.
        for (const [, { ws, meta }] of this.#clients) {
          if (ws.readyState !== ws.OPEN) continue;
          if (meta.subscriptions.has(topic) || meta.subscriptions.has('*')) {
            ws.send(msg);
            sentCount++;
          }
        }
      } else {
        for (const [, { ws, meta }] of this.#clients) {
          if (ws.readyState !== ws.OPEN) continue;
          const subs = meta.subscriptions;
          if (subs.has(topic) || subs.has('*')) {
            ws.send(msg);
            sentCount++;
          }
        }
      }

      this.#logger.debug?.('eventbus.broadcast.device', {
        topic, kind, deviceId: parsed.deviceId, sentCount
      });
      return sentCount;
    }

    // client-control:<clientId>: identity-routed. Delivered only to the one
    // connection whose identity matches the parsed clientId (set by an
    // `identify` message from the client). Envelope must validate against
    // the command contract — otherwise drop with a warn so malformed
    // relays don't poison the stream.
    if (typeof topic === 'string' && topic.startsWith(CLIENT_CONTROL_PREFIX)) {
      const targetClientId = topic.slice(CLIENT_CONTROL_PREFIX.length);
      if (!targetClientId) {
        this.#logger.warn?.('client-control.invalid-topic', { topic });
        return 0;
      }

      const validation = validateCommandEnvelope(payload);
      if (!validation.valid) {
        this.#logger.warn?.('client-control.envelope-invalid', {
          topic,
          clientId: targetClientId,
          error: validation.errors[0],
        });
        return 0;
      }

      let delivered = 0;
      for (const [, { ws, meta }] of this.#clients) {
        if (meta?.clientId !== targetClientId) continue;
        if (ws.readyState !== ws.OPEN) continue;
        ws.send(msg);
        delivered++;
      }
      if (delivered === 0) {
        this.#logger.debug?.('client-control.no-client', {
          topic,
          clientId: targetClientId,
        });
      }
      return delivered;
    }

    // A client acknowledgement returns only to the identified live caller
    // route. It is never a general subscription broadcast.
    if (typeof topic === 'string' && topic.startsWith(CLIENT_ACK_PREFIX)) {
      const targetClientId = topic.slice(CLIENT_ACK_PREFIX.length);
      if (!targetClientId) return 0;
      let delivered = 0;
      for (const [, { ws, meta }] of this.#clients) {
        if (meta?.clientId !== targetClientId || ws.readyState !== ws.OPEN) continue;
        ws.send(msg);
        delivered++;
      }
      return delivered;
    }

    // playback_state is a full broadcast topic.
    if (topic === PLAYBACK_STATE_TOPIC || topic === ARCADE_SESSIONS_TOPIC) {
      let sentCount = 0;
      for (const [, { ws, meta }] of this.#clients) {
        if (ws.readyState !== ws.OPEN) continue;
        const subs = meta.subscriptions;
        if (subs.has(topic) || subs.has('*')) {
          ws.send(msg);
          sentCount++;
        }
      }
      const logEvent = topic === ARCADE_SESSIONS_TOPIC
        ? 'eventbus.broadcast.arcade_sessions'
        : 'eventbus.broadcast.playback_state';
      this.#logger.debug?.(logEvent, {
        topic, sentCount
      });
      return sentCount;
    }

    // Legacy topics: if anyone subscribes to this exact topic, deliver.
    // Wildcard clients also continue to receive. For topics with no
    // subscribers and no internal handlers, warn and drop.
    const hasInternalSubscribers = this.#subscribers.has(topic)
      && (this.#subscribers.get(topic) || []).length > 0;
    let hasExternalSubscribers = false;
    for (const [, { ws, meta }] of this.#clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (meta.subscriptions.has(topic) || meta.subscriptions.has('*')) {
        hasExternalSubscribers = true;
        break;
      }
    }

    if (!hasInternalSubscribers && !hasExternalSubscribers && !isKnownTopic(topic)) {
      this.#logger.warn?.('bus.topic.unknown', { topic });
      return 0;
    }

    let sentCount = 0;
    for (const [, { ws, meta }] of this.#clients) {
      if (ws.readyState !== ws.OPEN) continue;
      const subs = meta.subscriptions;
      if (subs.has(topic) || subs.has('*')) {
        ws.send(msg);
        sentCount++;
      }
    }

    // Low-rate topics keep a line per push; stream topics are counted into a
    // per-minute `eventbus.window` summary (see broadcastLogWindow.mjs).
    this.#broadcastLog.record({
      topic,
      // Which push this was, so the log store can tell a story-read from a
      // coins-changed on the same topic.
      event: payload?.event ?? payload?.kind ?? null,
      learnerId: payload?.learnerId ?? null,
      sentCount,
      clientCount: this.#clients.size,
    });

    return sentCount;
  }

  // ===========================================================================
  // Client Subscription Management
  // ===========================================================================

  /**
   * Subscribe a client to topics
   * @param {string} clientId - Client ID
   * @param {string|string[]} topics - Topic(s) to subscribe to
   */
  subscribeClient(clientId, topics) {
    const client = this.#clients.get(clientId);
    if (!client) return;

    const topicList = Array.isArray(topics) ? topics : [topics];
    for (const topic of topicList) {
      client.meta.subscriptions.add(topic);
    }

    this.#logger.debug?.('eventbus.client_subscribed', { clientId, topics: topicList });

    // Replay last known device-state snapshot to the new subscriber.
    for (const topic of topicList) {
      this.#maybeReplayDeviceState(client, topic);
      this.#maybeReplayStartStatus(client, topic);
    }
    if (topicList.includes('*') && this.#startStatusService?.knownDeviceIds) {
      for (const deviceId of this.#startStatusService.knownDeviceIds()) {
        this.#maybeReplayStartStatus(client, `device-start:${deviceId}`);
      }
    }

    // Wildcard subscribers (every /media tab — predicate filters sync as
    // '*') get ALL cached device-states replayed, or a fresh tab shows
    // "Not reporting" for every idle device until its next heartbeat.
    if (topicList.includes('*') && this.#livenessService?.knownDeviceIds) {
      for (const deviceId of this.#livenessService.knownDeviceIds()) {
        this.#maybeReplayDeviceState(client, `device-state:${deviceId}`);
      }
    }
  }

  /**
   * Replay the last start status for `device-start:<id>` to a new subscriber.
   * @private
   */
  #maybeReplayStartStatus(client, topic) {
    const parsed = parseDeviceTopic(topic);
    if (!parsed || parsed.kind !== 'device-start') return;
    const status = this.#startStatusService?.get?.(parsed.deviceId);
    if (!status) return;
    try {
      if (client.ws?.readyState === client.ws?.OPEN) {
        client.ws.send(JSON.stringify({ ...status, topic, timestamp: nowTs(), replay: true }));
        this.#logger.debug?.('eventbus.replay.start_status', { topic, phase: status.phase });
      }
    } catch (err) {
      this.#logger.warn?.('eventbus.replay.start_status_error', { topic, error: err?.message });
    }
  }

  /**
   * Replay the last known device-state snapshot to a newly-subscribing
   * client. If no livenessService is wired, or no snapshot exists yet, this
   * is a no-op.
   *
   * @param {{ ws: object, meta: object }} client
   * @param {string} topic
   * @private
   */
  #maybeReplayDeviceState(client, topic) {
    const parsed = parseDeviceTopic(topic);
    if (!parsed || parsed.kind !== 'device-state') return;

    const liveness = this.#livenessService;
    if (!liveness || typeof liveness.getLastSnapshot !== 'function') {
      this.#logger.debug?.('eventbus.replay.no_liveness', { topic });
      return;
    }

    const cached = liveness.getLastSnapshot(parsed.deviceId);
    if (!cached || !cached.snapshot) {
      this.#logger.debug?.('eventbus.replay.no_snapshot', { topic });
      return;
    }

    try {
      // A device liveness already considers offline replays AS offline —
      // otherwise a fresh subscriber sees its last `playing` snapshot as a
      // live, controllable screen.
      const envelope = buildDeviceStateBroadcast({
        deviceId: parsed.deviceId,
        snapshot: cached.snapshot,
        reason: cached.online === false ? 'offline' : 'initial',
        ts: cached.lastSeenAt,
      });
      // `ageMs`: how long ago the device was last heard, measured entirely
      // on THIS server's clock (lastSeenAt is recorded at receipt here).
      // Clients age silence from their own receipt time, so without this a
      // replay of an hours-old snapshot would look freshly heard.
      const lastSeenMs = Date.parse(cached.lastSeenAt);
      const ageMs = Number.isFinite(lastSeenMs) ? Math.max(0, Date.now() - lastSeenMs) : undefined;
      // Envelope sets `topic: 'device-state'` (kind), but on the wire we
      // want the full topic string `device-state:<id>` so clients route it.
      const message = { ...envelope, topic, timestamp: nowTs(), ...(ageMs !== undefined ? { ageMs } : {}) };

      if (client.ws?.readyState === client.ws?.OPEN) {
        client.ws.send(JSON.stringify(message));
        this.#logger.debug?.('eventbus.replay.sent', {
          topic, deviceId: parsed.deviceId,
        });
      }
    } catch (err) {
      this.#logger.warn?.('eventbus.replay.error', {
        topic, error: err?.message,
      });
    }
  }

  /**
   * Unsubscribe a client from topics
   * @param {string} clientId - Client ID
   * @param {string|string[]} topics - Topic(s) to unsubscribe from
   */
  unsubscribeClient(clientId, topics) {
    const client = this.#clients.get(clientId);
    if (!client) return;

    const topicList = Array.isArray(topics) ? topics : [topics];
    for (const topic of topicList) {
      client.meta.subscriptions.delete(topic);
    }

    this.#logger.debug?.('eventbus.client_unsubscribed', { clientId, topics: topicList });
  }

  /**
   * Clear all subscriptions for a client
   * @param {string} clientId - Client ID
   */
  clearClientSubscriptions(clientId) {
    const client = this.#clients.get(clientId);
    if (!client) return;

    client.meta.subscriptions.clear();
    this.#logger.debug?.('eventbus.client_subscriptions_cleared', { clientId });
  }

  // ===========================================================================
  // Event Handlers
  // ===========================================================================

  /**
   * Register connection handler
   * @param {Function} callback - (clientId, meta) => void
   */
  onClientConnection(callback) {
    this.#connectionHandlers.push(callback);
  }

  /**
   * Register disconnection handler
   * @param {Function} callback - (clientId) => void
   */
  onClientDisconnection(callback) {
    this.#disconnectionHandlers.push(callback);
  }

  /**
   * Register message handler
   * @param {Function} callback - (clientId, message) => void
   */
  onClientMessage(callback) {
    this.#messageHandlers.push(callback);
  }

  /**
   * Register subscription handler — fired when a client's `subscribe`
   * bus_command takes effect. `bus_command` messages are handled inside
   * `#handleBusCommand` and never reach `#messageHandlers`, so this is the
   * only way application code can observe a subscription.
   * @param {Function} callback - (clientId, topics) => void
   */
  onClientSubscription(callback) {
    this.#subscriptionHandlers.push(callback);
  }

  setClientSubscriptionAuthorizer(callback) {
    this.#subscriptionAuthorizer = callback;
  }

  setClientMessageAuthorizer(callback) {
    this.#messageAuthorizer = callback;
  }

  // ===========================================================================
  // Metrics
  // ===========================================================================

  /**
   * Get connected client count
   * @returns {number}
   */
  getClientCount() {
    return this.#clients.size;
  }

  /**
   * Get client metadata
   * @param {string} clientId - Client ID
   * @returns {ClientMeta|null}
   */
  getClientMeta(clientId) {
    const client = this.#clients.get(clientId);
    return client ? client.meta : null;
  }

  /**
   * Get internal subscriber count for a topic
   * @param {string} topic - Topic
   * @returns {number}
   */
  getSubscriberCount(topic) {
    return (this.#subscribers.get(topic) || []).length;
  }

  /**
   * Count external WS clients subscribed to a topic (or wildcard).
   * @param {string} topic - Topic to check
   * @returns {number}
   */
  getTopicSubscriberCount(topic) {
    let count = 0;
    for (const [, { ws, meta }] of this.#clients) {
      if (ws.readyState === ws.OPEN) {
        if (meta.subscriptions.has(topic) || meta.subscriptions.has('*')) {
          count++;
        }
      }
    }
    return count;
  }

  /**
   * Get all topics with internal subscribers
   * @returns {string[]}
   */
  getTopics() {
    return Array.from(this.#subscribers.keys());
  }

  /**
   * Get event bus metrics
   * @returns {Object}
   */
  getMetrics() {
    return {
      running: this.#running,
      uptime: this.#metrics.startedAt ? Date.now() - this.#metrics.startedAt : 0,
      clients: {
        current: this.#clients.size,
        connected: this.#metrics.clientsConnected,
        disconnected: this.#metrics.clientsDisconnected
      },
      messages: {
        published: this.#metrics.messagesPublished,
        broadcast: this.#metrics.messagesBroadcast
      },
      topics: this.getTopics()
    };
  }

  // ===========================================================================
  // Private Methods
  // ===========================================================================

  /**
   * Handle new WebSocket connection
   * @private
   */
  #handleConnection(ws, req) {
    const clientId = crypto.randomUUID();
    const meta = {
      id: clientId,
      ip: req?.socket?.remoteAddress,
      userAgent: req?.headers?.['user-agent'],
      origin: req?.headers?.origin,
      subscriptions: new Set(),
      connectedAt: nowTs24()
    };

    this.#clients.set(clientId, { ws, meta });
    this.#metrics.clientsConnected++;

    this.#logger.info?.('eventbus.client_connected', { clientId, ip: meta.ip, userAgent: meta.userAgent, origin: meta.origin ?? null });

    // Notify handlers
    for (const handler of this.#connectionHandlers) {
      try {
        handler(clientId, meta);
      } catch (err) {
        this.#logger.error?.('eventbus.connection_handler_error', { error: err.message });
      }
    }

    // Track pong responses for stale connection detection
    ws._wsPongReceived = true;
    ws._wsPongMisses = 0;
    // Any pong clears the streak — STALE_PONG_MISSES counts CONSECUTIVE misses,
    // so an occasional dropped frame on a lossy link never accumulates toward a
    // termination the way a genuinely dead peer's does.
    ws.on('pong', () => { ws._wsPongReceived = true; ws._wsPongMisses = 0; });

    // Set up message handler
    ws.on('message', (rawMessage) => {
      this.#handleMessage(clientId, rawMessage);
    });

    // Set up close handler
    ws.on('close', () => {
      this.#handleDisconnection(clientId);
    });

    // Set up error handler
    ws.on('error', (err) => {
      this.#logger.error?.('eventbus.client_error', { clientId, error: err.message });
    });
  }

  /**
   * Handle incoming message from client
   * @private
   */
  #handleMessage(clientId, rawMessage) {
    let message;
    try {
      message = JSON.parse(rawMessage.toString());
    } catch (err) {
      this.#logger.warn?.('eventbus.invalid_message', { clientId, error: err.message });
      return;
    }

    // Handle built-in bus commands
    if (message.type === 'bus_command') {
      this.#handleBusCommand(clientId, message);
      return;
    }

    // Handle identity registration — clients send `{ type: 'identify', clientId }`
    // to claim a stable identity used for `client-control:<id>` routing.
    if (message.type === 'identify') {
      this.#handleIdentify(clientId, message);
      return;
    }
    if (message.type === 'identify_release') {
      const client = this.#clients.get(clientId);
      if (client?.meta.clientId === message.clientId) delete client.meta.clientId;
      return;
    }

    this.#dispatchClientMessage(clientId, message);
  }

  /**
   * A message a device sent some other way than its own socket (the phone app's
   * HTTP long-poll and ack, PhoneInboxService), handled exactly as if it had come in
   * on one: the same authorizer, the same handlers (client ingress, liveness, any
   * waitForMessage). `clientId` names the server-side sender; it has no socket.
   * @param {string} clientId
   * @param {Object} message
   */
  publishAsClient(clientId, message) {
    if (!message || typeof message !== 'object') return;
    this.#dispatchClientMessage(clientId, message);
  }

  #dispatchClientMessage(clientId, message) {
    if (this.#messageAuthorizer) {
      const result = this.#messageAuthorizer(clientId, message);
      if (result === false || result?.ok === false) {
        this.#logger.warn?.('eventbus.message_unauthorized', { clientId, code: result?.code });
        return;
      }
      if (result?.message) message = result.message;
    }

    // Notify message handlers
    for (const handler of this.#messageHandlers) {
      try {
        handler(clientId, message);
      } catch (err) {
        this.#logger.error?.('eventbus.message_handler_error', { error: err.message });
      }
    }
  }

  /**
   * Handle client identity registration. Records `clientId` on the client's
   * meta so `client-control:<id>` broadcasts can route to the specific
   * connection. Sends back an `identify_ack` for confirmation.
   *
   * @private
   */
  #handleIdentify(connectionId, message) {
    const identity = message?.clientId;
    if (typeof identity !== 'string' || identity.length === 0) {
      this.#logger.warn?.('eventbus.identify_invalid', { connectionId });
      return;
    }
    const client = this.#clients.get(connectionId);
    if (!client) return;

    const duplicate = [...this.#clients.entries()].some(([otherConnectionId, other]) => (
      otherConnectionId !== connectionId
      && other.ws.readyState === other.ws.OPEN
      && other.meta?.clientId === identity
    ));
    if (duplicate) {
      if (client.ws.readyState === client.ws.OPEN) {
        client.ws.send(JSON.stringify({
          type: 'identify_ack', clientId: identity, ok: false, code: 'IDENTITY_IN_USE',
          ...(message.nonce !== undefined ? { nonce: message.nonce } : {}),
        }));
      }
      return;
    }

    client.meta.clientId = identity;
    this.#logger.info?.('eventbus.client_identified', {
      connectionId,
      clientId: identity,
    });

    if (client.ws.readyState === client.ws.OPEN) {
      try {
        client.ws.send(JSON.stringify({
          type: 'identify_ack',
          clientId: identity,
          ...(message.nonce !== undefined ? { nonce: message.nonce, ok: true } : {}),
        }));
      } catch (err) {
        this.#logger.error?.('eventbus.identify_ack_error', {
          connectionId, error: err?.message,
        });
      }
    }
  }

  /**
   * Handle bus subscription commands
   * @private
   */
  #handleBusCommand(clientId, message) {
    const { action, topic, topics } = message;
    const targetTopics = topics || (topic ? [topic] : []);

    switch (action) {
      case 'subscribe':
        {
          const allowedTopics = targetTopics.filter(topic => !this.#subscriptionAuthorizer
            || this.#subscriptionAuthorizer(clientId, topic, message) !== false);
          const rejectedTopics = targetTopics.filter(topic => !allowedTopics.includes(topic));
          this.subscribeClient(clientId, allowedTopics);
          this.#logger.debug?.('eventbus.client_subscribed', { clientId, topics: allowedTopics, rejectedTopics });
        for (const handler of this.#subscriptionHandlers) {
          try {
            handler(clientId, allowedTopics);
          } catch (err) {
            this.#logger.error?.('eventbus.subscription_handler_error', { error: err.message });
          }
        }
        }
        break;
      case 'unsubscribe':
        this.unsubscribeClient(clientId, targetTopics);
        break;
      case 'clear_subscriptions':
        this.clearClientSubscriptions(clientId);
        break;
    }

    // Send acknowledgment
    const client = this.#clients.get(clientId);
    if (client && client.ws.readyState === client.ws.OPEN) {
      client.ws.send(JSON.stringify({
        type: 'bus_ack',
        action,
        currentSubscriptions: Array.from(client.meta.subscriptions)
      }));
    }
  }

  /**
   * Handle client disconnection
   * @private
   */
  #handleDisconnection(clientId) {
    this.#clients.delete(clientId);
    this.#metrics.clientsDisconnected++;

    this.#logger.info?.('eventbus.client_disconnected', { clientId });

    // Notify handlers
    for (const handler of this.#disconnectionHandlers) {
      try {
        handler(clientId);
      } catch (err) {
        this.#logger.error?.('eventbus.disconnection_handler_error', { error: err.message });
      }
    }
  }

  // ===========================================================================
  // One-Shot Message Waiting
  // ===========================================================================

  /**
   * Wait for a single incoming client message matching a predicate.
   * Returns a promise that resolves with the message or rejects on timeout.
   *
   * @param {Function} predicate - (message) => boolean
   * @param {number} timeoutMs - Timeout in milliseconds
   * @returns {Promise<Object>} The matching message
   */
  waitForMessage(predicate, timeoutMs) {
    return new Promise((resolve, reject) => {
      let timer;
      const handler = (_clientId, message) => {
        try {
          if (!predicate(message)) return;
        } catch {
          return; // predicate threw — skip this message
        }
        clearTimeout(timer);
        this.#removeMessageHandler(handler);
        resolve(message);
      };

      this.#messageHandlers.push(handler);

      timer = setTimeout(() => {
        this.#removeMessageHandler(handler);
        reject(new Error(`waitForMessage timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
  }

  /**
   * Remove a specific message handler.
   * @private
   */
  #removeMessageHandler(handler) {
    const idx = this.#messageHandlers.indexOf(handler);
    if (idx !== -1) this.#messageHandlers.splice(idx, 1);
  }

  /**
   * Inject a client message for testing. Only available in non-production.
   * @param {string} clientId
   * @param {Object} message
   */
  _testInjectClientMessage(clientId, message) {
    for (const handler of this.#messageHandlers) {
      try {
        handler(clientId, message);
      } catch (err) {
        this.#logger.error?.('eventbus.test_inject_error', { error: err.message });
      }
    }
  }

  /**
   * Test seam: route a raw incoming message through the full message handler
   * pipeline (including `bus_command` and `identify` handling). Unlike
   * `_testInjectClientMessage`, this exercises internal handlers too.
   * @param {string} clientId
   * @param {Object} message
   */
  _testHandleIncomingMessage(clientId, message) {
    const raw = typeof message === 'string' ? message : JSON.stringify(message);
    this.#handleMessage(clientId, raw);
  }

  /**
   * Get message handler count (for testing cleanup verification).
   * @returns {number}
   */
  get _messageHandlerCount() {
    return this.#messageHandlers.length;
  }

  // ===========================================================================
  // Direct Client Messaging
  // ===========================================================================

  /**
   * Send message to a specific client
   * @param {string} clientId - Client ID
   * @param {Object} message - Message to send
   * @returns {boolean} - Whether message was sent
   */
  sendToClient(clientId, message) {
    const client = this.#clients.get(clientId);
    if (!client || client.ws.readyState !== client.ws.OPEN) {
      return false;
    }

    const msg = typeof message === 'string' ? message : JSON.stringify(message);
    client.ws.send(msg);
    return true;
  }
}

export default WebSocketEventBus;
