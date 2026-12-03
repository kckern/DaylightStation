// peek/intent.js
// Intent versus actual: one machine per control, and one store of them per
// device. The web counterpart of the phone app's `Intent<T>`
// (__docs/reference/android/phone.md, "Intent versus actual"), which is the
// shared contract. The UI always shows what the person last asked for; the
// screen owns the outcome.
//
//   idle              nothing asked, or the gap closed: show the actual
//   sent              the first SENT_MS after asking: the intent, no cue
//   pending           the intent with a quiet cue ("Seeking to 8:56…")
//   catching-up       the screen reports buffering: the intent, loading cue
//   lost              no contact (the screen is stale or offline, or its ack
//                     never came while it was): the intent greyed, "trying";
//                     the timeout waits for contact
//   contradicted      for WORDS_MS: the actual, with plain words
//   changed-elsewhere for WORDS_MS: the actual and who changed it
//
// Rules:
// - Stamp. The screen's ack carries `appliedAt` and every report its own `ts`,
//   both on the screen's clock. A report stamped before `appliedAt`, a report
//   before the ack has arrived, or a reconnect replay can neither close nor
//   contradict the intent.
// - Close on the first fresh report the control's `matches` accepts.
// - Contradicted: a fresh report that differs once the ack has arrived and
//   CONTRADICT_AFTER_ACK_MS have passed (one heartbeat plus the debounce), a
//   refused ack, an ack that never came while the screen was reachable, or
//   the timeout (TIMEOUT_MS, BUFFERING_TIMEOUT_MS while buffering).
// - The newest intent replaces the older one silently.
// - Changed elsewhere: a note on the screen (`controls.notes`, one per remote
//   command that paused, stopped, replaced or moved it) from another device,
//   new since the intent opened and made after the command applied, ends the
//   gap with "Changed by <who>" (who from the note), unless the actual is
//   what was asked. Which controls a note changed: intentControls.NOTE_CONTROLS.
//
// `createIntent` is pure (time passed in). `createIntentStore` owns the
// machines per device and control, feeds them the fleet store's reports and
// the command's ack, and runs their clocks.

export const INTENT_SENT_MS = 300;
export const INTENT_TIMEOUT_MS = 15_000;
export const INTENT_BUFFERING_TIMEOUT_MS = 30_000;
export const INTENT_WORDS_MS = 4_000;
export const INTENT_CONTRADICT_AFTER_ACK_MS = 4_000;
export const INTENT_TICK_MS = 100;
// Ser: a press queued behind one still in flight (play/pause, volume,
// toggles) is dropped once it is older than this, with DROPPED_WORDS.
export const INTENT_SER_DROP_MS = 5_000;
export const INTENT_SEND_DROPPED = 'INTENT_SEND_DROPPED';
export const INTENT_DROPPED_WORDS = 'Too slow to send; try again';

const SHOWS_INTENT = new Set(['sent', 'pending', 'catching-up', 'lost']);

/** True for the phases in which a control draws the intent, not the actual. */
export const showsIntent = (phase) => SHOWS_INTENT.has(phase);

// The one words-versus-cue rule for a control's view (store.view / useIntent).
// A surface places them as it draws: control panels announce the cue only
// (media-sr-only, role="status") and show the words; line surfaces (the
// handle, the fleet row, the Home rows) may show either: `intentWords(v) ??
// intentCue(v)`. The two never hold text at once.

/** The quiet cue while the gap is open and the screen is reachable ("Starting Two…"); null otherwise. */
export const intentCue = (v) => (v?.showIntent && v.state !== 'lost' ? v.cue ?? null : null);

/** The words that show: Lost ("Can't reach Office · trying") and the words after an unmet change or a change elsewhere; null otherwise. */
export const intentWords = (v) => (v && v.state !== 'idle' && (v.state === 'lost' || !v.showIntent) ? v.cue ?? null : null);

const toMs = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
};

/**
 * One control's machine.
 * @param {object} opts
 * @param {string} opts.kind - the control ('seek', 'rate', …), for logs and words
 * @param {(actual:any, target:any, ctx:object) => boolean} opts.matches - the
 *   control's tolerance. `ctx` carries `elapsedMs` since the intent opened plus
 *   the report's own `ctx`.
 * @param {(event:object) => void} [opts.onEvent] - `{ type: 'opened'|'closed'|
 *   'contradicted'|'timeout'|'superseded', control, target, actual, ms, … }`
 */
export function createIntent({
  kind,
  matches,
  timeoutMs = INTENT_TIMEOUT_MS,
  bufferingTimeoutMs = INTENT_BUFFERING_TIMEOUT_MS,
  sentMs = INTENT_SENT_MS,
  wordsMs = INTENT_WORDS_MS,
  contradictAfterAckMs = INTENT_CONTRADICT_AFTER_ACK_MS,
  onEvent = null,
} = {}) {
  if (typeof matches !== 'function') throw new TypeError('createIntent: matches (function) is required');
  let gap = null; // { id, target, openedAt, ackAt, appliedStamp, buffering, lostSince, lostMs }
  let after = null; // { phase, target, actual, origin, reason, until }
  let actual;
  let version = 0;
  let opened = 0;

  const emit = (type, data) => {
    try { onEvent?.({ type, control: kind, ...data }); } catch { /* observer isolation */ }
  };
  const changed = () => { version += 1; };
  const elapsed = (at) => at - gap.openedAt - gap.lostMs - (gap.lostSince != null ? at - gap.lostSince : 0);
  const owns = (token) => gap && (token == null || token === gap.id);

  const showActual = (phase, at, extra = {}) => {
    after = { phase, target: gap.target, actual, until: at + wordsMs, ...extra };
    gap = null;
    changed();
  };
  const contradict = (at, reason, value = actual, code = null) => {
    emit(reason === 'timeout' ? 'timeout' : 'contradicted', {
      target: gap.target, actual: value, ms: at - gap.openedAt, reason, buffering: gap.buffering,
      ...(code ? { code } : {}),
    });
    showActual('contradicted', at, { reason, code });
  };

  const expire = (at) => {
    if (gap && gap.lostSince == null && elapsed(at) >= (gap.buffering ? bufferingTimeoutMs : timeoutMs)) {
      contradict(at, 'timeout');
    }
    if (after && at >= after.until) {
      after = null;
      changed();
    }
  };

  function connection(reachable, at) {
    if (!gap) return;
    if (!reachable && gap.lostSince == null) {
      gap.lostSince = at;
      changed();
    } else if (reachable && gap.lostSince != null) {
      gap.lostMs += at - gap.lostSince;
      gap.lostSince = null;
      changed();
    }
  }

  return {
    kind,

    /**
     * The person used the control. A newer intent silently replaces an open
     * one. Returns a token for `acknowledged`/`refused`/`unanswered`, so a late
     * answer to an older command cannot land on a newer intent.
     */
    open(target, at) {
      if (gap) emit('superseded', { target: gap.target, actual, ms: at - gap.openedAt, by: target });
      opened += 1;
      gap = { id: opened, target, openedAt: at, ackAt: null, appliedStamp: null, buffering: false, lostSince: null, lostMs: 0 };
      after = null;
      changed();
      emit('opened', { target, actual, ms: 0 });
      return opened;
    },

    /** The screen took the command at `appliedAt` (its clock); the ack arrived `at` (ours). */
    acknowledged(at, { appliedAt = null, token = null } = {}) {
      if (!owns(token) || gap.ackAt != null) return;
      gap.ackAt = at;
      gap.appliedStamp = toMs(appliedAt);
    },

    /**
     * The screen refused the command (or it was never sent: `reason`
     * 'dropped'). `code` is the screen's reason (the ack's code, e.g.
     * UNKNOWN_TRACK), handed to the control's words.
     */
    refused(at, token = null, reason = 'refused', code = null) {
      if (owns(token)) contradict(at, reason, actual, code);
    },

    /** No ack came: lost while the screen cannot be reached, contradicted otherwise. */
    unanswered(at, { reachable = true, token = null } = {}) {
      if (!owns(token)) return;
      if (reachable) contradict(at, 'no-answer');
      else connection(false, at);
    },

    /** Contact with the screen: `false` while it cannot be reached. */
    connection,

    /**
     * A report. `at` is when it arrived here; `stamp` is the screen's own
     * stamp; `replay` marks a server replay of a cached report.
     */
    report({ actual: value, at, stamp = null, replay = false, buffering = false, ctx = {} }) {
      actual = value;
      if (!gap) return;
      if (replay) return;
      if (gap.lostSince != null) connection(true, at);
      if (gap.ackAt == null) return; // published before the screen took it
      const stampMs = toMs(stamp);
      if (gap.appliedStamp != null && stampMs != null) {
        if (stampMs < gap.appliedStamp) return;
      } else if (at < gap.ackAt) {
        return;
      }
      if (gap.buffering !== (buffering === true)) {
        gap.buffering = buffering === true;
        changed();
      }
      if (gap.buffering) return;
      if (matches(value, gap.target, { ...ctx, elapsedMs: elapsed(at) })) {
        emit('closed', { target: gap.target, actual: value, ms: at - gap.openedAt, outcome: 'matched' });
        gap = null;
        changed();
        return;
      }
      if (at - gap.ackAt >= contradictAfterAckMs) contradict(at, 'differs', value);
    },

    /**
     * Someone else changed this control while the gap was open. With no
     * `stamp`/`seenAt` the caller has already judged it. With them (the
     * store's notes), it counts only once the ack has arrived, for a change
     * made after the command applied (`stamp`, the screen's clock, against
     * the ack's `appliedAt`; else first seen here after the ack), and only
     * when the actual is not what was asked (then the report closes it).
     * Returns true when it ended the gap.
     */
    changedElsewhere({ actual: value, origin = null, at, stamp, seenAt, ctx = {} }) {
      actual = value;
      if (!gap) return false;
      if (stamp !== undefined || seenAt !== undefined) {
        if (gap.ackAt == null) return false;
        const stampMs = toMs(stamp);
        if (gap.appliedStamp != null && stampMs != null) {
          if (stampMs < gap.appliedStamp) return false;
        } else if (!(Number.isFinite(seenAt) && seenAt >= gap.ackAt)) {
          return false;
        }
        if (matches(value, gap.target, { ...ctx, elapsedMs: elapsed(at) })) return false;
      }
      emit('closed', { target: gap.target, actual: value, ms: at - gap.openedAt, outcome: 'changed-elsewhere', origin });
      showActual('changed-elsewhere', at, { origin });
      return true;
    },

    /** Drop everything (a new item). No words. */
    reset() {
      if (!gap && !after) return;
      gap = null;
      after = null;
      changed();
    },

    /** What the control draws at `at`. Also runs the timeouts. */
    view(at) {
      expire(at);
      if (gap) {
        const phase = gap.lostSince != null ? 'lost'
          : gap.buffering ? 'catching-up'
            : at - gap.openedAt < sentMs ? 'sent' : 'pending';
        return { phase, target: gap.target, actual, openedAt: gap.openedAt, showIntent: true };
      }
      if (after) {
        return { phase: after.phase, target: after.target, actual: after.actual, origin: after.origin ?? null, reason: after.reason ?? null, code: after.code ?? null, showIntent: false };
      }
      return { phase: 'idle', target: null, actual, showIntent: false };
    },

    /** True while anything is on show besides the plain actual. */
    active: () => gap != null || after != null,

    version: () => version,
  };
}

// ── Tolerances (phone.md: seek ±3 s, speed equal) ──────────────────────────

export const SEEK_TOLERANCE_S = 3;

/** A seek lands within ±3 s of the target, or past it by no more than the play since. */
export function seekMatches(actual, target, { elapsedMs = 0, rate = 1, playing = false } = {}) {
  if (!Number.isFinite(actual) || !Number.isFinite(target)) return false;
  const ran = playing ? Math.max(0, elapsedMs) / 1000 * (Number.isFinite(rate) && rate > 0 ? rate : 1) : 0;
  return actual >= target - SEEK_TOLERANCE_S && actual <= target + SEEK_TOLERANCE_S + ran;
}

/** A speed is the one asked for. */
export function rateMatches(actual, target) {
  return Number.isFinite(actual) && Number.isFinite(target) && Math.abs(actual - target) < 1e-6;
}

// ── The per-device store ───────────────────────────────────────────────────

const BUFFERING_STATES = new Set(['buffering', 'loading', 'stalled']);
const IDLE_VIEW = Object.freeze({ phase: 'idle', state: 'idle', target: null, actual: undefined, value: undefined, showIntent: false, cue: null });

/**
 * One store per PeekProvider: every surface that shows a device (Peek, the
 * screen handle, the fleet, the Home rows) reads the same intent for it.
 *
 * @param {object} opts
 * @param {object} opts.fleetStore      - reports come from here
 * @param {(deviceId:string) => string} [opts.nameOf] - the screen's name, for words
 * @param {(event:object) => void} [opts.log] - `{ type, deviceId, control, target, actual, ms, … }`
 * @param {(snap:object) => Array<{ key:string, controls:string[], origin:object, at:string|null }>} [opts.elsewhere]
 *   - the snapshot's notes of changes made by remote commands
 *   (intentControls.elsewhereNotes), for Changed elsewhere
 * @param {() => string[]} [opts.selfIds] - this device's origin ids: its own notes never count
 */
export function createIntentStore({
  fleetStore,
  nameOf = (id) => id,
  log = null,
  nowFn = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  tickMs = INTENT_TICK_MS,
  elsewhere = null,
  selfIds = () => [],
} = {}) {
  const devices = new Map(); // deviceId -> { controls: Map<control, slot>, listeners: Set, detach, noteSeen }
  let ticker = null;

  const device = (deviceId) => {
    let d = devices.get(deviceId);
    if (!d) {
      d = { controls: new Map(), listeners: new Set(), detach: null, noteSeen: new Map() };
      devices.set(deviceId, d);
    }
    return d;
  };

  // An object value (the sleep timer's { mode, minutes }) keys by its content.
  const keyOf = (x) => (x !== null && typeof x === 'object' ? JSON.stringify(x) : String(x));
  const viewKey = (v) => `${v.phase}|${keyOf(v.target)}|${keyOf(v.actual)}|${v.cue}|${v.origin?.name ?? ''}`;

  const buildView = (deviceId, slot, at) => {
    const v = slot.machine.view(at);
    const screen = nameOf(deviceId) || 'The screen';
    const words = slot.spec.words ?? {};
    const say = (fn) => (typeof fn === 'function' ? fn({ value: v.target, actual: v.actual, screen, origin: v.origin, reason: v.reason ?? null, code: v.code ?? null }) : (fn ?? null));
    const cue = v.phase === 'pending' ? say(words.pending)
      : v.phase === 'catching-up' ? (say(words.catchingUp) ?? 'Catching up…')
        : v.phase === 'lost' ? (say(words.lost) ?? `Can't reach ${screen} · trying`)
          : v.phase === 'contradicted' && v.reason === 'dropped' ? (say(words.dropped) ?? INTENT_DROPPED_WORDS)
          : v.phase === 'contradicted' ? say(words.contradicted)
            : v.phase === 'changed-elsewhere' ? `Changed by ${v.origin?.name ?? 'someone else'}`
              : null;
    return { ...v, state: v.phase, value: v.showIntent ? v.target : v.actual, cue };
  };

  const refresh = (deviceId, at = nowFn()) => {
    const d = devices.get(deviceId);
    if (!d) return;
    let changed = false;
    for (const slot of d.controls.values()) {
      const next = buildView(deviceId, slot, at);
      if (!slot.view || viewKey(slot.view) !== viewKey(next)) {
        slot.view = next;
        changed = true;
      }
    }
    if (changed) for (const fn of [...d.listeners]) { try { fn(); } catch { /* observer isolation */ } }
  };

  const anyActive = () => [...devices.values()].some((d) => [...d.controls.values()].some((s) => s.machine.active()));
  const tick = () => {
    const at = nowFn();
    for (const deviceId of devices.keys()) refresh(deviceId, at);
    if (!anyActive()) { clearIntervalFn(ticker); ticker = null; }
  };
  const startTicker = () => { if (!ticker) ticker = setIntervalFn(tick, tickMs); };

  const reachable = (entry) => !!entry && !entry.isStale && !entry.offline;

  // Changed elsewhere: the screen's notes, each remembered with when it was
  // first seen here. A note counts for a control's intent when it is new
  // since the intent opened (not in the slot's baseline), names that control
  // and came from another device; the machine then judges its order against
  // the command's ack.
  const notesOf = (d, snap, at) => {
    if (typeof elsewhere !== 'function' || !snap) return [];
    let notes;
    try { notes = elsewhere(snap) ?? []; } catch { return []; }
    for (const note of notes) if (!d.noteSeen.has(note.key)) d.noteSeen.set(note.key, at);
    if (d.noteSeen.size > 50) {
      const live = new Set(notes.map((n) => n.key));
      for (const key of d.noteSeen.keys()) if (!live.has(key)) d.noteSeen.delete(key);
    }
    return notes;
  };
  const isSelf = (origin) => {
    const id = origin?.id;
    if (typeof id !== 'string' || !id) return false;
    let mine = [];
    try { mine = selfIds() ?? []; } catch { /* none */ }
    return mine.includes(id);
  };
  const judgeElsewhere = (d, slot, control, notes, value, at, snap) => {
    for (const note of notes) {
      if (!note.controls?.includes(control) || slot.baseline?.has(note.key) || isSelf(note.origin)) continue;
      const ended = slot.machine.changedElsewhere({
        actual: value, origin: note.origin ?? null, at, stamp: note.at ?? null,
        seenAt: d.noteSeen.get(note.key) ?? at, ctx: slot.spec.ctx?.(snap) ?? {},
      });
      if (ended) return;
    }
  };

  const feed = (deviceId, entry) => {
    const d = devices.get(deviceId);
    if (!d) return;
    const at = nowFn();
    const snap = entry?.snapshot ?? null;
    const ok = reachable(entry);
    const notes = ok && entry?.replayed !== true ? notesOf(d, snap, at) : [];
    for (const [control, slot] of d.controls) {
      slot.machine.connection(ok, at);
      if (!ok || !snap) continue;
      const value = slot.spec.read(snap);
      if (notes.length) judgeElsewhere(d, slot, control, notes, value, at, snap);
      slot.machine.report({
        actual: value,
        at,
        stamp: entry.reportedAt ?? null,
        replay: entry.replayed === true,
        buffering: BUFFERING_STATES.has(snap.state),
        ctx: slot.spec.ctx?.(snap) ?? {},
      });
    }
    refresh(deviceId, at);
  };

  const watch = (deviceId) => {
    const d = device(deviceId);
    if (d.detach || typeof fleetStore?.subscribeDevice !== 'function') return d;
    d.detach = fleetStore.subscribeDevice(deviceId, (entry) => feed(deviceId, entry));
    return d;
  };

  const slotFor = (deviceId, control, spec) => {
    const d = watch(deviceId);
    let slot = d.controls.get(control);
    if (!slot) {
      slot = {
        spec,
        view: null,
        machine: createIntent({
          kind: control,
          matches: (a, t, ctx) => slot.spec.matches(a, t, ctx),
          onEvent: (e) => { try { log?.({ ...e, deviceId }); } catch { /* observer isolation */ } },
        }),
      };
      d.controls.set(control, slot);
    } else {
      slot.spec = spec;
    }
    return slot;
  };

  return {
    /**
     * Use a control: show `value` at once, send it, and follow the screen's
     * answer. Resolves/rejects like `send` (the caller shows a failure copy).
     * spec: { value, read(snap), matches(actual, value, ctx), send(value),
     *         words: { pending, catchingUp, lost, contradicted }, ctx?(snap) }
     */
    open(deviceId, control, spec) {
      const slot = slotFor(deviceId, control, spec);
      const at = nowFn();
      const snap = fleetStore?.getEntry?.(deviceId)?.snapshot ?? null;
      if (snap) slot.machine.report({ actual: spec.read(snap), at, replay: true }); // seed the actual only
      // The notes already there were made before this intent: never "Changed by".
      slot.baseline = new Set(notesOf(devices.get(deviceId), snap, at).map((n) => n.key));
      const token = slot.machine.open(spec.value, at);
      refresh(deviceId, at);
      startTicker();
      let pending;
      try {
        pending = spec.send(spec.value);
      } catch (error) {
        slot.machine.refused(nowFn(), token);
        refresh(deviceId);
        throw error;
      }
      Promise.resolve(pending).then(
        (ack) => {
          slot.machine.acknowledged(nowFn(), { appliedAt: ack?.appliedAt ?? null, token });
          refresh(deviceId);
        },
        (error) => {
          const t = nowFn();
          if (/ack-timeout/.test(String(error?.message ?? ''))) {
            slot.machine.unanswered(t, { reachable: reachable(fleetStore?.getEntry?.(deviceId)), token });
          } else if (error?.code === INTENT_SEND_DROPPED) {
            slot.machine.refused(t, token, 'dropped');
          } else {
            slot.machine.refused(t, token, 'refused', typeof error?.code === 'string' ? error.code : null);
          }
          refresh(deviceId, t);
        },
      );
      return pending;
    },

    /** The one read every control uses: the intent while open, else the actual. */
    view(deviceId, control) {
      const slot = devices.get(deviceId)?.controls.get(control);
      if (!slot) return IDLE_VIEW;
      if (!slot.view) slot.view = buildView(deviceId, slot, nowFn());
      return slot.view;
    },

    /** The intent's value while open, else `fallback` (relative commands step from this). */
    valueOr(deviceId, control, fallback) {
      const v = this.view(deviceId, control);
      return v.showIntent ? v.target : fallback;
    },

    /** Drop a control's intent with no words (e.g. a new item). */
    reset(deviceId, control) {
      const slot = devices.get(deviceId)?.controls.get(control);
      if (!slot) return;
      slot.machine.reset();
      refresh(deviceId);
    },

    subscribe(deviceId, fn) {
      const d = device(deviceId);
      d.listeners.add(fn);
      if ([...d.controls.values()].some((s) => s.machine.active())) startTicker();
      return () => d.listeners.delete(fn);
    },

    /** Re-read the clocks now (tests and callers that just changed something). */
    refresh: (deviceId) => refresh(deviceId),

    destroy() {
      if (ticker) { clearIntervalFn(ticker); ticker = null; }
      for (const d of devices.values()) { try { d.detach?.(); } catch { /* ignore */ } }
      devices.clear();
    },
  };
}

export default createIntentStore;
