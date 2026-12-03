/**
 * THE PIANO'S ECHO IS NOT THE CHILD (2026-12-02). The piano sends every note we play through it back to MIDI in.
 * Measured from the time the note is DUE to sound, the echo arrives +80 to +300 ms later (recorded: a first note's
 * echo at due+81, due+94 and due+130; later notes of a phrase at due+169 to due+293). The note is handed to the
 * bridge up to ~400 ms before it is due (`midi.out.note-at` logs that hand-over with its `inMs`), so timing from the
 * hand-over is wrong by that much. A Listen that a key may end was ended by its own first note's echo, which then
 * played the take. So the notes a demonstration sends are kept here, `{ pitch, sentAt }` with `sentAt` the epoch ms
 * the note is due. An incoming note-on of the same pitch from `ECHO_EARLY_TOLERANCE_MS` before to `ECHO_WINDOW_MS`
 * after an unconsumed send's due time consumes that one send (the oldest) and is not the child's. The early
 * tolerance covers clock and scheduling jitter between our due time and the MIDI store's stamp. A key earlier than
 * that is the child's and leaves the send for its echo. One send absorbs at most one echo. A real key of another
 * pitch is never taken; a real key of the same pitch inside the window is (the accepted cost: a child playing along
 * on the coach's note has that key taken as the echo, and the real echo ~100 ms later counts as the key instead).
 *
 * Expiry is by due time, judged only when a key arrives (`takeEcho` at `at`): a send whose due time is more than the
 * window before `at` can no longer be echoed and is dropped. Sends are never expired against another send's (future)
 * due time; the list is only capped (`MAX_SENDS`, oldest out) so a long Listen nobody plays over cannot grow it.
 *
 * One shared ledger per page (`noteSent` / `takeEcho`): a take remounts its run, and the echo of the last notes
 * of a Listen can arrive after it has. Fed where a demonstration hands a note-on to the piano (useRunDemonstration);
 * read where the run takes its keys (ExerciseRun, `withoutEchoes`).
 */
export const ECHO_WINDOW_MS = 1200;
/** A same-pitch note-on this long BEFORE a send's due time still counts as its echo (clock and scheduling jitter). */
export const ECHO_EARLY_TOLERANCE_MS = 50;
const MAX_SENDS = 256;

export function createEchoLedger({ windowMs = ECHO_WINDOW_MS, earlyToleranceMs = ECHO_EARLY_TOLERANCE_MS } = {}) {
  let sent = [];
  return {
    /** A note-on of ours handed to the piano, due to sound at `sentAt` (epoch ms). */
    noteSent(pitch, sentAt = Date.now()) {
      sent.push({ pitch, sentAt });
      if (sent.length > MAX_SENDS) sent = sent.slice(-MAX_SENDS);
    },
    /** An incoming note-on at `at`: its send `{ pitch, msSinceSent }` if it is that send's echo (consumed), else null. */
    takeEcho(pitch, at = Date.now()) {
      sent = sent.filter((entry) => at - entry.sentAt <= windowMs);
      const index = sent.findIndex((entry) => entry.pitch === pitch && at - entry.sentAt >= -earlyToleranceMs);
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
