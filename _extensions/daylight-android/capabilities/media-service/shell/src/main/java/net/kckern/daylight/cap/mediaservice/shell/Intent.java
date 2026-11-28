package net.kckern.daylight.cap.mediaservice.shell;

import java.util.function.BiPredicate;
import java.util.function.Function;
import java.util.function.LongSupplier;

/**
 * One control's intent against what the player reports (ops spec 2026-11-28-player-intent-vs-actual).
 * The UI always shows the INTENT; the player, here or on a screen, owns the OUTCOME; while they differ
 * the UI shows an honest in-between state and never snaps to the outcome while a newer intent is open.
 *
 * <pre>
 *   SETTLED  no open intent, or the actual matches it       shown: the actual
 *   SENT     asked under 300 ms ago                          shown: the intent, no cue
 *   PENDING  over 300 ms, reports old or missing             the intent + a quiet cue
 *   CATCHING_UP  the player is buffering or loading          the intent + a loading cue
 *   LOST     the player cannot be reached                    the intent, greyed, "Can't reach X · trying"
 *   CONTRADICTED  timeout (15 s, 30 s buffering) or an ack'd, settled report that differs:
 *            the actual + plain words, for LINE_MS
 *   OVERRIDDEN    someone else changed it: the actual + who, for LINE_MS
 *   NO_ANSWER     timed out and the command was never acknowledged: "X didn't answer", for LINE_MS
 * </pre>
 * Contradicted needs positive evidence: an acknowledged command whose report is evidence (a real,
 * advancing reading; a state word) and differs. A report that is no evidence (a position stuck at 0: an
 * unverified clock) proves nothing: after an acknowledgement it ends the gap as arrived-unconfirmed
 * ({@link #unconfirmed()}): no cue and no failure line, the intent still shown (and extrapolated by the
 * caller) until a report with evidence replaces it; a timeout after an acknowledgement ends the same way.
 * <pre>
 * </pre>
 * One open intent per control: the newest wins and the old gap is dropped silently. A report stamped
 * before the intent can neither close nor contradict it. Pure and clock-injected; one per control.
 */
final class Intent<T> {
    enum Phase { SETTLED, SENT, PENDING, CATCHING_UP, LOST, CONTRADICTED, OVERRIDDEN, NO_ANSWER }

    static final long SENT_MS = 300, TIMEOUT_MS = 15_000, BUFFERING_MS = 30_000, LINE_MS = 4_000, GRACE_AFTER_ACK_MS = 4_000;

    /** The cue and the plain words for a control. */
    interface Words<T> {
        String pending(T intent);
        String contradicted(String screen, T intent, T actual);

        interface Contradicted<T> { String of(String screen, T intent, T actual); }

        static <T> Words<T> of(Function<T, String> pending, Contradicted<T> contradicted) {
            return new Words<T>() {
                @Override public String pending(T intent) { return pending.apply(intent); }
                @Override public String contradicted(String screen, T intent, T actual) { return contradicted.of(screen, intent, actual); }
            };
        }
    }

    private final LongSupplier clock;
    private final BiPredicate<T, T> matches;
    private final Words<T> words;
    private final long timeoutMs;

    private boolean open, lost, buffering, unconfirmed, sawEvidence;
    private long unconfirmedAt = -1;
    private T intent, lastActual;
    private long askedAt, deadline, ackedAt = -1;
    /** The closed-by-failure state shown for LINE_MS: CONTRADICTED or OVERRIDDEN, with when and its words' inputs. */
    private Phase closed = Phase.SETTLED;
    private long closedAt = -1;
    private T closedIntent, closedActual;
    private String closedBy = "";
    private String lastAnnounced = "";

    Intent(LongSupplier clock, BiPredicate<T, T> matches, Words<T> words) { this(clock, matches, words, TIMEOUT_MS); }

    /** {@code timeoutMs}: how long a gap may stay open (a share's fetch takes longer than a volume change). */
    Intent(LongSupplier clock, BiPredicate<T, T> matches, Words<T> words, long timeoutMs) {
        this.clock = clock;
        this.matches = matches;
        this.words = words;
        this.timeoutMs = timeoutMs;
    }

    /** The person asked for {@code value}: it is shown at once, and any older open intent is dropped. */
    void ask(T value) {
        long now = clock.getAsLong();
        open = true;
        lost = false;
        buffering = false;
        intent = value;
        askedAt = now;
        deadline = now + timeoutMs;
        ackedAt = -1;
        unconfirmed = false;
        sawEvidence = false;
        closed = Phase.SETTLED;
        closedAt = -1;
        lastAnnounced = "";
    }

    /** The player took the command (the send succeeded): a settled report that differs after the grace is then a contradiction. */
    void acknowledged() { if (open) ackedAt = clock.getAsLong(); }

    /**
     * A report from the player.
     *
     * @param actual     what it says
     * @param reportedAt when it was true (a report stamped before the intent says nothing about it)
     * @param bufferingNow the player is buffering or loading toward the intent
     * @param lostNow    the player could not be reached (the report carries nothing)
     * @param overriddenBy who changed it when the screen says so ("the TV remote"), else ""
     */
    void report(T actual, long reportedAt, boolean bufferingNow, boolean lostNow, String overriddenBy) {
        report(actual, reportedAt, bufferingNow, lostNow, overriddenBy, true);
    }

    /** As above; {@code evidence} false when the reading cannot be trusted (a position of 0 or one that does not advance). */
    void report(T actual, long reportedAt, boolean bufferingNow, boolean lostNow, String overriddenBy, boolean evidence) {
        long now = clock.getAsLong();
        if (!open && unconfirmed) {
            // Arrived without confirmation: the first report with evidence says what is true.
            if (!lostNow && !bufferingNow && evidence && reportedAt >= unconfirmedAt) {
                unconfirmed = false;
                if (!matches.test(intent, actual)) close(Phase.CONTRADICTED, now, actual, "");
            }
            return;
        }
        if (!open) return;
        if (reportedAt < askedAt) return;
        if (lostNow) {
            lost = true;
            // A lost player is not a slow one: the clock waits for contact.
            deadline = Math.max(deadline, now + timeoutMs);
            return;
        }
        lost = false;
        lastActual = actual;
        buffering = bufferingNow;
        if (bufferingNow) {
            deadline = askedAt + Math.max(BUFFERING_MS, timeoutMs);
            if (now >= deadline) expire(now);
            return;
        }
        if (matches.test(intent, actual)) { open = false; return; }
        if (!evidence) {
            // Acknowledged, and the screen's reading proves nothing: arrived, unconfirmed (no cue, no failure).
            if (ackedAt >= 0 && reportedAt > ackedAt) arriveUnconfirmed(now);
            else if (now >= deadline) expire(now);
            return;
        }
        sawEvidence = true;
        if (overriddenBy != null && !overriddenBy.isEmpty()) { close(Phase.OVERRIDDEN, now, actual, overriddenBy); return; }
        if (now >= deadline || (ackedAt >= 0 && reportedAt > ackedAt + GRACE_AFTER_ACK_MS)) close(Phase.CONTRADICTED, now, actual, "");
    }

    private void expire(long now) {
        if (ackedAt < 0) { close(Phase.NO_ANSWER, now, lastActual, ""); return; }
        if (sawEvidence) { close(Phase.CONTRADICTED, now, lastActual, ""); return; }
        arriveUnconfirmed(now);
    }

    private void arriveUnconfirmed(long now) {
        open = false;
        unconfirmed = true;
        unconfirmedAt = now;
        closed = Phase.SETTLED;
        closedAt = -1;
    }

    /** The command was taken, nothing proved the outcome: the intent is shown on from when it ended. */
    boolean unconfirmed() { refresh(); return unconfirmed; }

    /** When the gap ended unconfirmed (the clock's time), else -1. */
    long unconfirmedAt() { return unconfirmed ? unconfirmedAt : -1; }

    private void close(Phase how, long now, T actual, String by) {
        open = false;
        closed = how;
        closedAt = now;
        closedIntent = intent;
        closedActual = actual;
        closedBy = by;
    }

    private void refresh() {
        if (open && !lost && clock.getAsLong() >= deadline) expire(clock.getAsLong());
    }

    boolean isOpen() { refresh(); return open; }

    Phase phase() {
        refresh();
        long now = clock.getAsLong();
        if (open) {
            if (lost) return Phase.LOST;
            if (buffering) return Phase.CATCHING_UP;
            return now - askedAt < SENT_MS ? Phase.SENT : Phase.PENDING;
        }
        if (closedAt >= 0 && now - closedAt <= LINE_MS) return closed;
        return Phase.SETTLED;
    }

    /** What to draw: the intent while a gap is open, the actual otherwise. */
    T shown(T actual) { return isOpen() || unconfirmed ? intent : actual; }

    T intent() { return intent; }

    boolean showsCue() {
        Phase p = phase();
        return p == Phase.PENDING || p == Phase.CATCHING_UP || p == Phase.LOST;
    }

    /** The intent is greyed: the player cannot be reached. */
    boolean greyed() { return phase() == Phase.LOST; }

    /** The words for the phase now; "" for none ({@code screen}: the player's name). */
    String line(String screen) {
        switch (phase()) {
            case PENDING: case CATCHING_UP: return words.pending(intent);
            case LOST: return "Can’t reach " + screen + " · trying";
            case CONTRADICTED: return words.contradicted(screen, closedIntent, closedActual);
            case NO_ANSWER: return screen + " didn\u2019t answer";
            case OVERRIDDEN: return "Changed by " + closedBy;
            default: return "";
        }
    }

    /** What TalkBack is told: the line, once per gap (null when it has been said or there is none). */
    String announcement(String screen) {
        String line = line(screen);
        if (line.isEmpty() || line.equals(lastAnnounced)) return null;
        lastAnnounced = line;
        return line;
    }
}
