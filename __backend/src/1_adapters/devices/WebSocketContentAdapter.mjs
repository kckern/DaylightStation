/**
 * WebSocketContentAdapter - Content control via WebSocket broadcast
 *
 * Implements IContentControl port for devices connected via WebSocket.
 * Broadcasts structured CommandEnvelopes (shared-contracts §6.2) to a topic
 * the target device is subscribed to.
 *
 * @module adapters/devices
 */

import { randomUUID } from 'node:crypto';
import { buildCommandEnvelope } from '#shared-contracts/media/envelopes.mjs';
import { decodeItemAction } from '#shared-contracts/media/item-action.mjs';
import { isLoadContentQueueOp } from '#shared-contracts/media/commands.mjs';
import { InfrastructureError } from '#system/utils/errors/index.mjs';
import { IContentControl } from '#apps/devices/ports/IContentControl.mjs';
import { CONTENT_ID_KEYS, resolveContentId } from '#apps/devices/ports/contentControlQuery.mjs';

/** An item action's queue params, with the load's end mode (`endOfQueue`) riding along. */
function itemActionParams(query) {
  const action = decodeItemAction(query.itemAction);
  if (!action) return null;
  return query.endOfQueue ? { ...action, endOfQueue: query.endOfQueue } : action;
}

export class WebSocketContentAdapter extends IContentControl {
  #topic;
  #deviceId;
  #wsBus;
  #daylightHost;
  #logger;
  #metrics;

  constructor(config, deps = {}) {
    super();
    if (!deps.wsBus) {
      throw new InfrastructureError('WebSocketContentAdapter requires wsBus', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'wsBus',
      });
    }
    if (!config?.deviceId) {
      throw new InfrastructureError('WebSocketContentAdapter requires deviceId', {
        code: 'MISSING_CONFIG',
        field: 'deviceId',
      });
    }

    this.#topic = config.topic;
    this.#deviceId = config.deviceId;
    this.#wsBus = deps.wsBus;
    this.#daylightHost = config.daylightHost;
    this.#logger = deps.logger || console;

    this.#metrics = { startedAt: Date.now(), loads: 0, errors: 0 };
  }

  // eslint-disable-next-line no-unused-vars
  async prepareForContent(_options = {}) {
    return { ok: true };
  }

  async load(path, query = {}) {
    const startTime = Date.now();
    this.#metrics.loads++;

    // A broadcast to a topic nobody subscribes to reaches nothing. Report it
    // as not delivered (PR-10: a failed press never reads as sent) instead of
    // returning ok for a message that vanished.
    const subscribers = typeof this.#wsBus.getTopicSubscriberCount === 'function'
      ? this.#wsBus.getTopicSubscriberCount(this.#topic)
      : null;
    if (subscribers === 0) {
      this.#metrics.errors++;
      this.#logger.warn?.('websocket.load.no-receiver', { topic: this.#topic, deviceId: this.#deviceId });
      return { ok: false, topic: this.#topic, error: 'Screen not connected (no receiver subscribed)' };
    }

    // Display/scene delivery: `display=<contentId>` carries no media contentId;
    // broadcast a `display` command the screen routes to display:content.
    if (typeof query.display === 'string' && query.display.length > 0) {
      try {
        const commandId = randomUUID();
        const envelope = buildCommandEnvelope({
          targetDevice: this.#deviceId,
          command: 'display',
          commandId,
          params: { contentId: query.display },
        });
        await this.#wsBus.broadcast(this.#topic, envelope);
        this.#logger.info?.('websocket.load.display', {
          topic: this.#topic, deviceId: this.#deviceId, commandId, contentId: query.display,
        });
        return { ok: true, topic: this.#topic, commandId, loadTimeMs: Date.now() - startTime };
      } catch (error) {
        this.#metrics.errors++;
        this.#logger.error?.('websocket.load.error', {
          topic: this.#topic, deviceId: this.#deviceId, error: error.message,
        });
        return { ok: false, topic: this.#topic, error: error.message };
      }
    }

    const resolved = resolveContentId(query);

    if (!resolved) {
      this.#metrics.errors++;
      const error = `WebSocketContentAdapter.load: no contentId could be resolved from query keys ${CONTENT_ID_KEYS.join(', ')}`;
      this.#logger.error?.('websocket.load.missing-contentId', {
        topic: this.#topic,
        deviceId: this.#deviceId,
        queryKeys: Object.keys(query),
      });
      return { ok: false, topic: this.#topic, error };
    }

    const { contentId, resolvedKey } = resolved;
    // op and contentId are stripped from `options` above; the canonical values
    // here cannot be clobbered by stray query keys.
    const requestedOp = isLoadContentQueueOp(query.op) ? query.op : 'play-now';

    const options = { ...query };
    delete options[resolvedKey];
    delete options.op; // strip — we set canonical op below
    delete options.dispatchId; // routing correlator becomes commandId, never a queue param

    try {
      const commandId = typeof query.dispatchId === 'string' && query.dispatchId.length > 0
        ? query.dispatchId
        : randomUUID();
      const envelope = buildCommandEnvelope({
        targetDevice: this.#deviceId,
        command: 'queue',
        commandId,
        params: itemActionParams(query) ?? { ...options, op: requestedOp, contentId },
      });

      this.#logger.info?.('websocket.load', {
        topic: this.#topic,
        deviceId: this.#deviceId,
        commandId,
        contentId,
        optionKeys: Object.keys(options),
      });

      await this.#wsBus.broadcast(this.#topic, envelope);

      return {
        ok: true,
        topic: this.#topic,
        commandId,
        loadTimeMs: Date.now() - startTime,
      };
    } catch (error) {
      this.#metrics.errors++;
      this.#logger.error?.('websocket.load.error', {
        topic: this.#topic,
        deviceId: this.#deviceId,
        error: error.message,
      });
      return { ok: false, topic: this.#topic, error: error.message };
    }
  }

  async getStatus() {
    const subscribers = this.#wsBus.getSubscribers?.(this.#topic) || [];
    return {
      ready: subscribers.length > 0,
      provider: 'websocket',
      topic: this.#topic,
      subscriberCount: subscribers.length,
    };
  }

  getMetrics() {
    return {
      provider: 'websocket',
      topic: this.#topic,
      deviceId: this.#deviceId,
      uptime: Date.now() - this.#metrics.startedAt,
      loads: this.#metrics.loads,
      errors: this.#metrics.errors,
    };
  }
}

export default WebSocketContentAdapter;
