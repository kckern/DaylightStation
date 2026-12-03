/**
 * The settle rule: one remote control's intent against the device's reported actual.
 *
 * The web counterpart of the phone's `Intent<T>` (contract: `__docs/reference/android/phone.md`,
 * "Intent versus actual"). A control shows what the person last asked for until the device
 * agrees, then shows the actual. Framework-free: usable from a React hook (keep one instance in
 * a ref and re-render on each reading) or a plain module.
 *
 *   const settle = createSettle({ now, timeoutMs = 15000, busyTimeoutMs = 30000,
 *                                 wordsMs = 4000, contradictAfterMs = 4000 });
 *
 *   settle.open(target, { matches, words, staleMayClose, contradictAfterMs }) → token
 *     Opens (or supersedes) the intent. The newest open always wins; an older token's
 *     accepted()/rejected() is ignored.
 *     - matches(target, actual) → boolean   equality or tolerance (default Object.is)
 *     - words(target, actual, reason) → string   plain words naming the device, shown when
 *       the intent is contradicted ("MIDI didn't connect to Piano speaker")
 *     - staleMayClose: true   a matching reading closes whatever its stamp (for sources whose
 *       stamp does not move when the target is already reached, e.g. a Home Assistant entity's
 *       last_changed). A stale differing reading still never contradicts.
 *     - contradictAfterMs   overrides the factory value for this intent. Pass Infinity when the
 *       device reports no in-progress state (a differing reading is then not a settled answer),
 *       so only the window or an explicit error contradicts.
 *   settle.accepted(token, at = now())   the device took the command at `at`.
 *   settle.rejected(token, reason)        the device refused the command: contradicted at once.
 *   settle.reading({ value, startedAt, busy?, error? }) → 'idle' | 'pending' | 'closed' | 'contradicted'
 *     A reading of the actual, stamped with when its request STARTED. It is fresh when
 *     startedAt ≥ the accept time. Only fresh readings settle the intent:
 *     - matching → closed (the intent is dropped; the actual is shown)
 *     - `error` (the device's own failure reason) → contradicted at once, words carry the reason
 *     - differing, not busy, started ≥ accept + contradictAfterMs → contradicted
 *     - otherwise still pending
 *     `busy: true` (device buffering/connecting) stretches the window to busyTimeoutMs.
 *   settle.view() → { phase: 'idle'|'pending'|'contradicted', target, actual, words?, reason?, token }
 *     Evaluates the timeout lazily: past the window the intent turns contradicted (words with
 *     no reason). Contradiction words last wordsMs, then the view goes idle on the actual.
 *     Never a silent flip back.
 *   settle.reset()   drops the intent and its words (keeps the last actual).
 *
 * Callers own the transport: send once per open, through the device's newest-wins serializer
 * (`./serialize.mjs`), and treat a press whose target equals the open intent's target as a
 * no-op (no re-send). A press the serializer drops as too slow is `rejected(token, words)`.
 */

const FALLBACK_WORDS = () => "That didn't take effect";

export function createSettle({
  now = () => Date.now(),
  timeoutMs = 15000,
  busyTimeoutMs = 30000,
  wordsMs = 4000,
  contradictAfterMs = 4000,
} = {}) {
  let seq = 0;
  let intent = null; // { token, target, matches, words, staleMayClose, settledAfterMs, openedAt, acceptedAt, busy }
  let shown = null; // { target, words, reason, until, token } while contradiction words are on screen
  let actual;

  const contradict = (reason) => {
    const words = intent.words(intent.target, actual, reason) || FALLBACK_WORDS();
    shown = { target: intent.target, words, reason, until: now() + wordsMs, token: intent.token };
    intent = null;
    return 'contradicted';
  };

  const expire = () => {
    if (intent) {
      const window = intent.busy ? busyTimeoutMs : timeoutMs;
      if (now() >= intent.openedAt + window) contradict(undefined);
    }
    if (shown && now() >= shown.until) shown = null;
  };

  return {
    open(target, { matches = Object.is, words = FALLBACK_WORDS, staleMayClose = false, contradictAfterMs: settledAfterMs = contradictAfterMs } = {}) {
      seq += 1;
      shown = null;
      intent = { token: seq, target, matches, words, staleMayClose, settledAfterMs, openedAt: now(), acceptedAt: null, busy: false };
      return seq;
    },

    accepted(token, at = now()) {
      if (intent && intent.token === token && intent.acceptedAt == null) intent.acceptedAt = at;
    },

    rejected(token, reason) {
      if (intent && intent.token === token) contradict(reason);
    },

    reading({ value, startedAt, busy = false, error } = {}) {
      actual = value;
      expire();
      if (!intent) return shown ? 'contradicted' : 'idle';
      intent.busy = Boolean(busy);
      const fresh = intent.acceptedAt != null && startedAt >= intent.acceptedAt;
      const matched = intent.matches(intent.target, value);
      if (matched && (fresh || intent.staleMayClose)) { intent = null; return 'closed'; }
      if (!fresh) return 'pending';
      if (error) return contradict(error);
      if (!matched && !busy && startedAt >= intent.acceptedAt + intent.settledAfterMs) return contradict(undefined);
      return 'pending';
    },

    view() {
      expire();
      if (intent) return { phase: 'pending', target: intent.target, actual, token: intent.token };
      if (shown) return { phase: 'contradicted', target: shown.target, actual, words: shown.words, reason: shown.reason, token: shown.token };
      return { phase: 'idle', target: undefined, actual };
    },

    reset() { intent = null; shown = null; },
  };
}
