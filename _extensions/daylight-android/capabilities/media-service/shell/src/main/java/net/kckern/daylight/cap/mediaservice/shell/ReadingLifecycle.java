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
}
