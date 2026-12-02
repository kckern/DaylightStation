package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Where a following text view should be, and whether the person is holding it. Shared by
 * lyrics and the reading view (spec D4, D7): lyrics hold {@link #HOLD_TIMER_MS} after the last
 * touch and then follow again; text holds until the person taps Back to the reading, scrolls
 * the marked block back into view, seeks, or a new item starts ({@link #resume}). Pure: the
 * caller passes the clock.
 */
final class FollowScroll {
    /** {@code TIMER}: lyrics, follow again 4 s after the last touch. {@code UNTIL_BACK}: text, no timer. */
    enum Hold { TIMER, UNTIL_BACK }

    /** The chip at the bottom of the text: none, or which way the marked block is. */
    enum Chip { NONE, DOWN, UP }

    static final long HOLD_TIMER_MS = 4_000;
    /** A tap this soon after a scroll ends is a finger stopping a fling, not a seek (spec 5.4). */
    static final long TAP_QUIET_MS = 300;

    private final Hold hold;
    private boolean held;
    /** TIMER: the last touch. UNTIL_BACK: the moment the hold began. */
    private long heldAt;
    private boolean scrolled;
    private long scrollEndedAt;

    FollowScroll(Hold hold) { this.hold = hold; }

    Hold hold() { return hold; }

    /** The person touched or scrolled the view by hand. */
    void userScrolled(long now) {
        if (hold == Hold.TIMER || !held) heldAt = now;
        held = true;
    }

    /** A scroll (or fling) by hand came to rest. */
    void scrollEnded(long now) {
        scrolled = true;
        scrollEndedAt = now;
    }

    /** Whether the view should follow the reading at {@code now}. */
    boolean following(long now) {
        if (!held) return true;
        if (hold == Hold.TIMER && now - heldAt >= HOLD_TIMER_MS) {
            held = false;
            return true;
        }
        return false;
    }

    /**
     * Follow again ({@code why}: chip, in-view, seek, skip, block, item; for the caller's
     * telemetry). Returns how long the view was held, or -1 when it was not held.
     */
    long resume(String why, long now) {
        if (!following(now)) {
            held = false;
            return Math.max(0, now - heldAt);
        }
        return -1;
    }

    /** Whether a tap on a block may act at {@code now}. */
    boolean tapAllowed(long now) {
        return !scrolled || now - scrollEndedAt >= TAP_QUIET_MS;
    }

    /**
     * The scroll position that puts the mark a third of the way down a view {@code viewH} tall.
     * A block taller than half the view also moves within itself by {@code fraction} (0..1, the
     * share of its time that has passed), so the part being read stays in the middle third.
     */
    static int targetY(int blockTop, int blockHeight, int viewH, float fraction) {
        int third = viewH / 3;
        int y;
        if (blockHeight <= viewH / 2) {
            y = blockTop - third;
        } else {
            float f = Float.isNaN(fraction) ? 0f : Math.max(0f, Math.min(1f, fraction));
            y = blockTop + Math.round(f * blockHeight) - third;
        }
        return Math.max(0, y);
    }

    /**
     * Which chip to show: none while following; otherwise the direction of the marked block
     * ({@code markTop}..{@code markBottom}) from the visible window ({@code scrollY}, {@code viewH}).
     * A mark in view answers NONE: the caller resumes following.
     */
    static Chip chip(boolean following, int markTop, int markBottom, int scrollY, int viewH) {
        if (following) return Chip.NONE;
        if (markTop >= scrollY + viewH) return Chip.DOWN;
        if (markBottom <= scrollY) return Chip.UP;
        return Chip.NONE;
    }
}
