package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The screen-on rule for reading (spec D8, 5.10), beside {@link VideoLifecycle#keepsScreenOn}:
 * the screen stays on while a text stage is in view and the item plays, and for a minute after
 * a pause, so a paused phone left on a table sleeps. Pure.
 */
final class ReadingLifecycle {
    private ReadingLifecycle() { }

    static final long AFTER_PAUSE_MS = 60_000;

    /**
     * {@code pausedAtMs}: when the item paused, or -1 when there is no pause to count from.
     * {@code pausedAtMs} and {@code now} must be read from the same monotonic clock
     * ({@code SystemClock.elapsedRealtime()}), never wall-clock time.
     */
    static boolean keepsScreenOn(boolean textInView, boolean playing, long pausedAtMs, long now) {
        if (!textInView) return false;
        if (playing) return true;
        return pausedAtMs >= 0 && now - pausedAtMs < AFTER_PAUSE_MS;
    }

    /**
     * The one screen-on decision for Now playing: {@code videoKeeps} is
     * {@link VideoLifecycle#keepsScreenOn}'s answer, the rest is {@link #keepsScreenOn}'s. Either
     * keeps the screen on; neither undoes the other (a talk's picture over its text is both).
     */
    static boolean screenOn(boolean videoKeeps, boolean textInView, boolean playing, long pausedAtMs, long now) {
        return videoKeeps || keepsScreenOn(textInView, playing, pausedAtMs, now);
    }

    /**
     * The pause moment after this check: -1 while playing, {@code now} on the edge from playing to
     * not, otherwise unchanged (still paused, or never seen playing: no moment to count from).
     */
    static long pausedAt(boolean wasPlaying, boolean playing, long pausedAtMs, long now) {
        if (playing) return -1;
        return wasPlaying ? now : pausedAtMs;
    }
}
