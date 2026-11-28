package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A seek on a screen that has not finished yet: the seek control's {@link Intent} (PlayerIntents.seek)
 * with the times passed in. The bar and time stay at the target while snapshots still carry the old
 * place; released by a snapshot within 3 s of the target from a screen that is not buffering, or after
 * 15 s (30 s while it buffers), when the screen's position is shown with a plain line for
 * {@link #LINE_MS}. A second seek replaces the target. Pure.
 */
final class PendingSeek {
    static final long LINE_MS = Intent.LINE_MS;

    private long now;
    private long lastPosition = -1;
    private String lastState = "";
    private final Intent<Long> intent = PlayerIntents.seek(() -> now);

    /** A seek to {@code targetMs} was sent at {@code at}. */
    void begin(long targetMs, long at) { now = at; lastPosition = -1; intent.ask(Math.max(0, targetMs)); }

    /** The screen's answer: its position and state word. */
    void onSnapshot(long positionMs, String state, long at) {
        now = at;
        boolean buffering = "buffering".equals(state) || "loading".equals(state) || "stalled".equals(state);
        // A reading is evidence only when it is real: it moved since the last one, or the screen is paused on a place.
        boolean moved = lastPosition >= 0 && positionMs != lastPosition;
        boolean pausedHere = "paused".equals(state) && positionMs > 0;
        boolean evidence = positionMs > 0 && (moved || pausedHere);
        lastPosition = positionMs;
        lastState = state;
        intent.report(positionMs, at, buffering, false, "", evidence);
    }

    /** Held at the target after an unconfirmed arrival: the target plus the time since, while it plays. */
    boolean unconfirmed(long at) { now = at; return intent.unconfirmed(); }

    long extrapolated(long at, boolean playing) {
        now = at;
        long t0 = intent.unconfirmedAt();
        return intent.intent() + (playing && t0 >= 0 ? Math.max(0, at - t0) : 0);
    }

    /** A gap is open now (not merely held at the target after an unconfirmed arrival). */
    boolean open(long at) { now = at; return intent.isOpen(); }

    boolean held(long at) { now = at; return intent.isOpen() || intent.unconfirmed(); }

    long shown(long reportedMs, long at) {
        now = at;
        return intent.unconfirmed() ? extrapolated(at, !"paused".equals(lastState)) : intent.shown(reportedMs);
    }

    /** "Seeking to 1:20…" while held (after a moment), a plain note after a timeout, else "". */
    String line(long at) { now = at; return intent.line("The screen"); }

    /** The same intent, for the cues (TalkBack, the pulse). */
    Intent<Long> intent(long at) { now = at; return intent; }

    static String clock(long ms) {
        long s = Math.max(0, ms) / 1000, h = s / 3600, m = s % 3600 / 60, sec = s % 60;
        return h > 0 ? h + ":" + (m < 10 ? "0" : "") + m + ":" + (sec < 10 ? "0" : "") + sec : m + ":" + (sec < 10 ? "0" : "") + sec;
    }
}
