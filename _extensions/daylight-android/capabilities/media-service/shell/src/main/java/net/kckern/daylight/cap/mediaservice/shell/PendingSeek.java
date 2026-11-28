package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A seek on a screen that has not finished yet. The phone moves the bar to the target at once; the
 * snapshots that follow still carry the old place until the screen has seeked and its stream caught
 * up, which used to snap the bar back and then forward again. While held, the position shown stays at
 * the target and snapshots away from it are ignored; it is released by a snapshot within
 * {@link #TOLERANCE_MS} of the target from a screen that is not buffering, or after {@link #TIMEOUT_MS}
 * (a buffering screen waits longer, never past {@link #MAX_MS}), when the screen's own position is shown
 * again with a plain line for {@link #LINE_MS}. A second seek replaces the target. Pure: time comes in.
 */
final class PendingSeek {
    static final long TOLERANCE_MS = 3_000, TIMEOUT_MS = 15_000, MAX_MS = 30_000, EXTEND_MS = 5_000, LINE_MS = 4_000;

    private boolean active;
    private long target, began, deadline, timedOutAt = -1, timedOutTarget;

    /** A seek to {@code targetMs} was sent at {@code now}. */
    void begin(long targetMs, long now) {
        active = true;
        target = Math.max(0, targetMs);
        began = now;
        deadline = now + TIMEOUT_MS;
        timedOutAt = -1;
    }

    /** The screen's answer: its position and state word. Releases the hold, or extends it while it buffers. */
    void onSnapshot(long positionMs, String state, long now) {
        if (!active) return;
        boolean buffering = "buffering".equals(state) || "loading".equals(state) || "stalled".equals(state);
        if (buffering) deadline = Math.min(began + MAX_MS, Math.max(deadline, now + EXTEND_MS));
        if (now >= deadline) { expire(now); return; }
        if (!buffering && Math.abs(positionMs - target) <= TOLERANCE_MS) active = false;
    }

    /** Whether the target is still being held at {@code now}. */
    boolean held(long now) {
        if (active && now >= deadline) expire(now);
        return active;
    }

    private void expire(long now) {
        active = false;
        timedOutAt = now;
        timedOutTarget = target;
    }

    /** The position to draw: the target while held, else what the screen reported. */
    long shown(long reportedMs, long now) { return held(now) ? target : reportedMs; }

    /** The status line: "Seeking to 1:20…" while held, a plain note after a timeout, else "". */
    String line(long now) {
        if (held(now)) return "Seeking to " + clock(target) + "…";
        if (timedOutAt >= 0 && now - timedOutAt <= LINE_MS) return "The screen didn’t move to " + clock(timedOutTarget);
        return "";
    }

    static String clock(long ms) {
        long s = Math.max(0, ms) / 1000, h = s / 3600, m = s % 3600 / 60, sec = s % 60;
        return h > 0 ? h + ":" + (m < 10 ? "0" : "") + m + ":" + (sec < 10 ? "0" : "") + sec : m + ":" + (sec < 10 ? "0" : "") + sec;
    }
}
