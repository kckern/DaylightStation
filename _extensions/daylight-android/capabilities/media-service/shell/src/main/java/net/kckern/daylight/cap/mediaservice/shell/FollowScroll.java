package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Where a following text view should be, and whether the person is holding it. Shared by
 * lyrics and the reading view (spec D4, D7): lyrics hold {@link #HOLD_TIMER_MS} after the last
 * touch and then follow again; text holds until the person taps Back to the reading, scrolls
 * the marked block's top back into view after it had left ({@link #markInView}), seeks, or a
 * new item starts ({@link #resume}). Pure: the caller passes the clock (one monotonic clock,
 * {@code SystemClock.elapsedRealtime()}, for every call).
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
    /** The moment the current hold began (reported by {@link #resume}). */
    private long heldSince;
    /** The last touch: a TIMER hold runs out {@link #HOLD_TIMER_MS} after it. */
    private long lastTouch;
    /** UNTIL_BACK: the marked block's top has left the window since the hold began. */
    private boolean markLeft;
    private boolean scrolled;
    private long scrollEndedAt;

    FollowScroll(Hold hold) { this.hold = hold; }

    Hold hold() { return hold; }

    /** The person touched or scrolled the view by hand. */
    void userScrolled(long now) {
        if (!following(now)) {
            lastTouch = now;
            return;
        }
        held = true;
        heldSince = now;
        lastTouch = now;
        markLeft = false;
    }

    /** A scroll (or fling) by hand came to rest. */
    void scrollEnded(long now) {
        scrolled = true;
        scrollEndedAt = now;
    }

    /** Whether the view should follow the reading at {@code now}. */
    boolean following(long now) {
        if (!held) return true;
        if (hold == Hold.TIMER && now - lastTouch >= HOLD_TIMER_MS) {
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
            markLeft = false;
            return Math.max(0, now - heldSince);
        }
        return -1;
    }

    /**
     * The scroll moved; {@code topInView} is {@link #topInView} for the marked block. While a text
     * (UNTIL_BACK) hold is on, this records the top leaving the window, and resumes following
     * (why {@code scrolled-back}) only when the top comes back after having left. A hand scroll
     * that never takes the top out of view keeps the hold. Returns true when it resumed.
     * Lyrics (TIMER) never resume this way.
     */
    boolean markInView(boolean topInView, long now) {
        if (hold != Hold.UNTIL_BACK || following(now)) return false;
        if (!topInView) {
            markLeft = true;
            return false;
        }
        if (!markLeft) return false;
        resume("scrolled-back", now);
        return true;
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

    /** Whether the marked block's top ({@code markTop}) is inside the window {@code scrollY}..{@code scrollY + viewH}. */
    static boolean topInView(int markTop, int scrollY, int viewH) {
        return markTop >= scrollY && markTop < scrollY + viewH;
    }

    /**
     * Which chip to show: none while following; otherwise which way the marked block's top is
     * from the window ({@code scrollY}, {@code viewH}). A tall block whose top is above the window
     * answers UP even with its body in view. NONE while held only means the top is in view: it is
     * not a reason to resume (that is {@link #markInView}, which needs the top to have left first).
     */
    static Chip chip(boolean following, int markTop, int scrollY, int viewH) {
        if (following) return Chip.NONE;
        if (markTop >= scrollY + viewH) return Chip.DOWN;
        if (markTop < scrollY) return Chip.UP;
        return Chip.NONE;
    }
}
