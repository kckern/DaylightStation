package net.kckern.daylight.cap.mediaservice.shell;

/** What the picture-in-picture window is told, as plain numbers. Pure. */
final class PipParams {
    private PipParams() { }

    /** The widest and tallest shape Android accepts (2.39:1 either way). */
    static final int LIMIT_NUM = 239, LIMIT_DEN = 100;

    /**
     * The window's shape as {numerator, denominator}: the picture's width (times its pixel
     * shape) over its height, 16:9 when the size is not known, clamped to what Android allows.
     */
    static int[] ratio(int width, int height, float pixelRatio) {
        if (width <= 0 || height <= 0) return new int[] { 16, 9 };
        float par = pixelRatio > 0f && !Float.isNaN(pixelRatio) && !Float.isInfinite(pixelRatio) ? pixelRatio : 1f;
        int num = Math.max(1, Math.round(width * par));
        long cross = (long) num * LIMIT_DEN;
        if (cross > (long) height * LIMIT_NUM) return new int[] { LIMIT_NUM, LIMIT_DEN };
        if ((long) num * LIMIT_NUM < (long) height * LIMIT_DEN) return new int[] { LIMIT_DEN, LIMIT_NUM };
        return new int[] { num, height };
    }

    /** Android 12's auto-enter (home or a swipe up goes to PiP with no call) while a video plays. */
    static boolean autoEnter(int sdk, boolean videoPlaying) { return sdk >= 31 && videoPlaying; }

    /**
     * Whether Android 12's auto-enter (home enters the window with no call from here) should be
     * armed: only for the picture, and only when the window would show it (the cover stage, no
     * D-pad). Re-sent whenever this changes, so a stopped video never leaves it armed.
     */
    static boolean autoEnterArmed(String setting, boolean playing, boolean hasVideo, boolean stageIsArt, boolean padShown,
                                  boolean allowed, int sdk) {
        return autoEnter(sdk, VideoLifecycle.onLeave(setting, playing, hasVideo, allowed) == VideoLifecycle.Leave.PIP)
                && allowed && stageIsArt && !padShown;
    }

    /** Picture-in-picture needs Android 8 and the system feature. */
    static boolean allowed(int sdk, boolean hasFeature) { return sdk >= 26 && hasFeature; }

    /** The play/pause button in the window names what it will do. */
    static String actionLabel(boolean playing) { return playing ? "Pause" : "Play"; }
}
