package net.kckern.daylight.cap.mediaservice.shell;

/** Double-tap the left or right third of the picture to step 10 s; repeated double-taps add up (+20, +30). Pure. */
final class DoubleTapSeek {
    static final long STEP_MS = 10_000;
    static final long WINDOW_MS = 1000;

    private int side;
    private int count;
    private long lastAt = Long.MIN_VALUE / 2;

    /** -1 for the left third, +1 for the right, 0 for the middle. */
    static int side(float x, float width) {
        if (width <= 0) return 0;
        return x < width / 3f ? -1 : x > width * 2f / 3f ? 1 : 0;
    }

    /** One double-tap on {@code s}; returns the total step so far in ms (negative for back), 0 for the middle. */
    long tap(long now, int s) {
        if (s == 0) return 0;
        if (s != side || now - lastAt > WINDOW_MS) count = 0;
        side = s;
        count++;
        lastAt = now;
        return side * count * STEP_MS;
    }

    String label() { return (side < 0 ? "-" : "+") + count * 10 + " s"; }

    /** Where the player goes: the position at the first tap of the run plus the total, kept inside the video. */
    static long target(long from, long total, long durationMs) {
        long t = from + total;
        if (t < 0) t = 0;
        if (durationMs > 0 && t > durationMs) t = durationMs;
        return t;
    }
}
