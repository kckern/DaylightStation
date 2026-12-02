/**
 * Quick Input Intake
 * @module quick-input/application/QuickInputIntake
 *
 * One input captured away from the chat (a recording, a typed note, a photo)
 * handed to a bot exactly once. The intake owns what is the same for every
 * bot and kind: one input id is processed once, a retry finishes what an
 * earlier attempt left undone, the day's allowance is kept, and the time the
 * input was captured is believed only when it can be. What a bot does with
 * the input is its kind handler.
 *
 * A kind handler:
 *
 *   lookup?(input)  -> state | null
 *       Has the bot already stored this input? The state it returns is what
 *       the replies need (for a journal entry, its text). A handler with no
 *       lookup is asked nothing: the ledger's own record decides.
 *
 *   findCapture?(input) -> { complete, state } | null
 *   finishCapture?(state) -> void
 *       Resume a durable capture that has additional processing of its own.
 *       A complete capture only needs its ledger acknowledgement repaired.
 *
 *   process(input)  -> { state?, summary? }
 *                    | { nothing: 'empty_transcription' | 'unusable_input', notify? }
 *                    | { unavailable: true }
 *       Take the input in and store it. `summary` is added to the accepted
 *       answer. `nothing` means there was nothing usable in it; `notify`, if
 *       given, tells the user so and may fail without failing the input.
 *       `failure` (a short machine word, e.g. 'not-castable') is kept with the
 *       outcome and added to the refusal's body, so a retry answers it again.
 *       `dailyLimit: { limit, retryAfterSeconds }` answers the daily-limit refusal for a limit
 *       the bot itself reached (not stored; may be sent again).
 *       `unavailable` means a service the bot needs is not configured; the
 *       input is not stored and may be sent again.
 *       Throwing means the attempt failed and may be tried again.
 *
 *   replies?: [{ step, send(input, state) }]
 *       What is sent to the user afterwards, in order. Each is noted in the
 *       ledger when it has gone, so a retry sends only the ones that have not.
 *
 * `input` is { conversationId, username, inputId, body, mimeType, capturedAt, clientFeatures, deviceId }
 * where `capturedAt` is a Date when the client's recorded time was believed
 * and null otherwise, `clientFeatures` the client's declared features ([] when
 * none) and `deviceId` the sending device's `X-Daylight-Device` value (null
 * when the command named none), for a handler that checks another binding.
 */

import { recordedTime } from './recordedTime.mjs';

export class QuickInputIntake {
  #bot;
  #kind;
  #handler;
  #ledger;
  #clock;
  #logger;
  #events;
  #describe;
  // Inputs being processed right now, so a retry that arrives while the
  // first attempt is still running joins it and does not start a second.
  #inFlight;

  /**
   * @param {Object} deps
   * @param {string} deps.bot - 'journalist' | 'nutribot'
   * @param {string} deps.kind - 'voice' | 'text' | 'photo'
   * @param {Object} deps.handler - The bot's kind handler (see above)
   * @param {import('./QuickInputLedger.mjs').QuickInputLedger} deps.ledger - This bot's ledger
   * @param {() => number} [deps.clock] - Epoch ms
   * @param {Map} [deps.inFlight] - Shared across intakes for a single running backend
   * @param {Object} [deps.logger]
   * @param {string} [deps.events] - Prefix of the log events this intake emits
   * @param {(input: Object) => Object} [deps.describe] - The fields an event names the input by
   */
  constructor({ bot, kind, handler, ledger, clock = Date.now, inFlight = new Map(), logger = {}, events = 'quick_input', describe = null } = {}) {
    if (!bot) throw new Error('bot is required');
    if (!kind) throw new Error('kind is required');
    if (typeof handler?.process !== 'function') throw new Error('handler is required');
    if (!ledger?.record || !ledger?.admission) throw new Error('ledger is required');
    this.#inFlight = inFlight;
    this.#bot = bot;
    this.#kind = kind;
    this.#handler = handler;
    this.#ledger = ledger;
    this.#clock = clock;
    this.#logger = logger;
    this.#events = events;
    this.#describe = describe || (({ inputId, username }) => ({ inputId, username, bot, kind }));
  }

  get bot() { return this.#bot; }
  get kind() { return this.#kind; }

  /**
   * Whether an input of `bytes` would be taken today, asked before the body is read.
   * @returns {{allowed: true} | {allowed: false, limit: 'inputs'|'bytes', retryAfterSeconds: number}}
   */
  admission({ username, inputId, bytes = 0 }) {
    // An interrupted meal may need only its receipt. Check the actual bytes
    // inside execute after the durable lookup establishes whether parsing is needed.
    if (this.#handler.findCapture && this.#ledger.record(username, this.#kind, inputId)) return { allowed: true };
    return this.#ledger.admission(username, this.#kind, inputId, bytes);
  }

  /**
   * @param {Object} input
   * @param {string} input.conversationId - The user's conversation with the bot
   * @param {string} input.username
   * @param {string} input.inputId - The client's id for this input
   * @param {Buffer} input.body
   * @param {string} input.mimeType
   * @param {number|null} [input.recordedAt] - Epoch ms the input was captured
   * @returns {Promise<{kind: 'accepted', inputId: string}
   *   | {kind: 'duplicate', inputId: string}
   *   | {kind: 'resumed', inputId: string}
   *   | {kind: 'empty_transcription'|'unusable_input', inputId: string}
   *   | {kind: 'unavailable', inputId: string}
   *   | {kind: 'daily_limit', inputId: string, limit: 'inputs'|'bytes', retryAfterSeconds: number}>}
   *   `resumed`: the input was already stored and this call sent the replies
   *   an earlier attempt did not.
   */
  async execute(input) {
    const key = JSON.stringify([this.#bot, this.#kind, input.username, input.inputId]);
    let work = this.#inFlight.get(key);
    if (!work) {
      work = this.#run(input).finally(() => this.#inFlight.delete(key));
      this.#inFlight.set(key, work);
    }
    const result = await work;
    if (input.wantsFinalReceipt || !result.finalReceipt) return result;
    const { finalReceipt, ...legacy } = result;
    return legacy;
  }

  async #run({ conversationId, username, inputId, body, mimeType, recordedAt = null, wantsFinalReceipt = false, clientFeatures = [], deviceId = null }) {
    const kind = this.#kind;
    const steps = this.#handler.replies || [];
    const noted = (step) => `${step}Sent`;

    const record = this.#ledger.record(username, kind, inputId);
    if (record?.outcome) return { kind: record.outcome, inputId, ...(record.failure && { failure: record.failure }) };

    // deviceId: the sending device (`X-Daylight-Device`), for a handler that must check another binding.
    const input = { conversationId, username, inputId, body, mimeType, capturedAt: null, clientFeatures, deviceId };
    const storedReceipt = () => this.#handler.storedReceipt
      ? { finalReceipt: this.#handler.storedReceipt(input) } : {};

    // A meal is durable before its processing and receipt are complete.
    // Recover from that checkpoint without re-uploading bytes to the parser.
    if (this.#handler.findCapture && record?.saved && !record.acknowledgement?.finalReceipt) {
      // A still-unresolved caller can recover a receipt saved by an older payload
      // without ever invoking the parser or writing another destination entry.
      if (wantsFinalReceipt) {
        const capture = await this.#handler.findCapture(input);
        if (capture?.complete && capture.acknowledgement?.finalReceipt) {
          this.#ledger.mark(username, kind, inputId, { saved: true, acknowledgement: capture.acknowledgement });
          return { kind: 'duplicate', inputId, ...capture.acknowledgement };
        }
      }
    }
    if (this.#handler.findCapture && !record?.saved) {
      const capture = await this.#handler.findCapture(input);
      if (capture) {
        let acknowledgement = capture.acknowledgement || {};
        if (!capture.complete) {
          const admission = this.#ledger.admission(username, kind, inputId, 0, { processing: false });
          if (!admission.allowed) return { kind: 'daily_limit', inputId, limit: admission.limit, retryAfterSeconds: admission.retryAfterSeconds };
          this.#ledger.countAttempt(username, kind, inputId, 0, { processing: false });
          acknowledgement = await this.#handler.finishCapture(capture.state) || {};
        }
        this.#ledger.mark(username, kind, inputId, { saved: true, acknowledgement });
        return { kind: capture.complete ? 'duplicate' : 'resumed', inputId, ...acknowledgement };
      }
    }

    // The bot's own store is the record of what was taken in; the ledger says
    // whether the replies went out. Stored with no ledger record is finished.
    let state = this.#handler.lookup ? await this.#handler.lookup(input) : (record?.saved ? {} : null);
    if (state && (!record || steps.every(({ step }) => record[noted(step)]))) {
      return { kind: 'duplicate', inputId, ...record?.acknowledgement, ...storedReceipt() };
    }
    const resuming = Boolean(state);

    // The real size against the user's day. The route asks the same question
    // from the declared length before reading the body; an upload with no
    // declared length is first measured here.
    const bytes = body?.length ?? 0;
    const admission = this.#ledger.admission(username, kind, inputId, resuming ? 0 : bytes);
    if (!admission.allowed) {
      return { kind: 'daily_limit', inputId, limit: admission.limit, retryAfterSeconds: admission.retryAfterSeconds };
    }
    this.#ledger.countAttempt(username, kind, inputId, bytes, { processing: !resuming });

    // Which replies have gone out. Only a stored input can have sent any.
    const sent = resuming ? record : {};
    let summary = {};

    if (!resuming) {
      const { at, ignored } = recordedTime(recordedAt, this.#clock());
      if (ignored) {
        this.#logger.info?.(`${this.#events}.recordedAtIgnored`, { ...this.#describe(input), reason: ignored });
      }
      input.capturedAt = at;

      const outcome = await this.#handler.process(input) || {};
      if (outcome.unavailable) return { kind: 'unavailable', inputId };
      // A limit the bot's own destination reached: retryable, so not noted as an outcome.
      if (outcome.dailyLimit) return { kind: 'daily_limit', inputId, limit: outcome.dailyLimit.limit ?? 'inputs', retryAfterSeconds: outcome.dailyLimit.retryAfterSeconds };
      if (outcome.nothing) {
        // Noted first, so a retry of the same input does not redo the work.
        this.#ledger.mark(username, kind, inputId, { outcome: outcome.nothing, ...(outcome.failure && { failure: outcome.failure }) });
        if (outcome.notify) {
          try {
            await outcome.notify();
          } catch (error) {
            this.#logger.warn?.(`${this.#events}.apologyFailed`, { ...this.#describe(input), error: error?.message });
          }
        }
        return { kind: outcome.nothing, inputId, ...(outcome.failure && { failure: outcome.failure }) };
      }

      state = outcome.state ?? {};
      summary = { ...outcome.summary, ...outcome.acknowledgement };
      this.#ledger.mark(username, kind, inputId, {
        saved: true, ...(outcome.acknowledgement && { acknowledgement: outcome.acknowledgement }), ...Object.fromEntries(steps.map(({ step }) => [noted(step), false])),
      });
    }

    for (const { step, send } of steps) {
      if (sent[noted(step)]) continue;
      await send(input, state);
      this.#ledger.mark(username, kind, inputId, { [noted(step)]: true });
    }

    return { kind: resuming ? 'resumed' : 'accepted', inputId, ...summary, ...storedReceipt() };
  }
}

export default QuickInputIntake;
