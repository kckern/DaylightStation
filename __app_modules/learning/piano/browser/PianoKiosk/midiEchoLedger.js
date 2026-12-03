/**
 * THE PIANO'S ECHO IS NOT THE CHILD (2026-12-02). The piano sends every note we play through it back to MIDI in,
 * ~0.5-0.7 s after we hand it over (the bridge's loopback check relies on exactly that). A Listen that a key may end
 * was ended by its own first note's echo, which then played the take. So the notes a demonstration sends are kept
 * here, `{ pitch, sentAt }` with `sentAt` the epoch ms the note is DUE to sound (it is handed over up to 400 ms
 * ahead of that). An incoming note-on of the same pitch from `ECHO_MIN_DELAY_MS` to `ECHO_WINDOW_MS` after an
 * unconsumed send's due time consumes that one send and is not the child's. One sooner than that is a real key
 * (a child playing along with the coach) and leaves the send for its echo. One send absorbs at most one echo;
 * sends past the window expire. A real key of another pitch is never taken; a real key of the same pitch inside
 * the window is (the accepted cost: the child's next key counts).
 *
 * One shared ledger per page (`noteSent` / `takeEcho`): a take remounts its run, and the echo of the last notes
 * of a Listen can arrive after it has. Fed where a demonstration hands a note-on to the piano (useRunDemonstration);
 * read where the run takes its keys (ExerciseRun, `withoutEchoes`).
 */
export const ECHO_WINDOW_MS = 1200;
/** The piano's echo comes ~0.5-0.7 s after a note sounds; a same-pitch key sooner than this after it is the child's. */
export const ECHO_MIN_DELAY_MS = 150;

export function createEchoLedger({ windowMs = ECHO_WINDOW_MS, minDelayMs = ECHO_MIN_DELAY_MS } = {}) {
  let sent = [];
  const expire = (now) => { sent = sent.filter((entry) => now - entry.sentAt <= windowMs); };
  return {
    /** A note-on of ours handed to the piano, due to sound at `sentAt` (epoch ms). */
    noteSent(pitch, sentAt = Date.now()) {
      expire(sentAt);
      sent.push({ pitch, sentAt });
    },
    /** An incoming note-on at `at`: its send `{ pitch, msSinceSent }` if it is that send's echo (consumed), else null. */
    takeEcho(pitch, at = Date.now()) {
      expire(at);
      const index = sent.findIndex((entry) => entry.pitch === pitch && at - entry.sentAt >= minDelayMs);
      if (index < 0) return null;
      const [entry] = sent.splice(index, 1);
      return { pitch, msSinceSent: Math.round(at - entry.sentAt) };
    },
    size: () => sent.length,
    clear() { sent = []; },
  };
}

const shared = createEchoLedger();
export const noteSent = (pitch, sentAt) => shared.noteSent(pitch, sentAt);
export const takeEcho = (pitch, at) => shared.takeEcho(pitch, at);
/** Tests only: start from an empty ledger. */
export const clearSentNotes = () => shared.clear();

/**
 * The held keys (`Map<pitch, { timestamp }>`, the MIDI store's) without the echoes. Each note-on is judged once, by
 * its own stamp, and the verdict kept in `decided` (pitch -> { note, echo }) while that note is down: a held real
 * key is never re-judged against a later send, and an echo stays out until its note-off. Returns `notes` itself
 * when nothing is dropped. `onDrop({ pitch, msSinceSent })` is told once per dropped note-on.
 */
export function withoutEchoes(notes, decided, { ledger = shared, onDrop, now = Date.now } = {}) {
  for (const [pitch, verdict] of decided) if (notes.get(pitch) !== verdict.note) decided.delete(pitch);
  let dropped = false;
  for (const [pitch, note] of notes) {
    let verdict = decided.get(pitch);
    if (!verdict) {
      const echo = ledger.takeEcho(pitch, Number.isFinite(note?.timestamp) ? note.timestamp : now());
      verdict = { note, echo: Boolean(echo) };
      decided.set(pitch, verdict);
      if (echo) onDrop?.(echo);
    }
    if (verdict.echo) dropped = true;
  }
  if (!dropped) return notes;
  return new Map([...notes].filter(([pitch]) => !decided.get(pitch).echo));
}
