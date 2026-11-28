package net.kckern.daylight.cap.mediaservice.shell;

/** The orientation rules of video fullscreen. Pure. */
final class FullscreenOrientation {
    private FullscreenOrientation() { }

    enum Lock { SENSOR_LANDSCAPE, NONE }

    private static boolean tall(int w, int h) { return w > 0 && h > 0 && w < h; }

    /** Entering fullscreen locks either landscape for a wide video; a vertical clip plays in portrait. */
    static Lock onEnter(int videoW, int videoH) { return tall(videoW, videoH) ? Lock.NONE : Lock.SENSOR_LANDSCAPE; }

    /** The window turned: fullscreen ends when it became portrait and nothing locked it (and the video is not vertical). */
    static boolean exitsOnPortrait(boolean locked, boolean landscapeNow, int videoW, int videoH) {
        return !locked && !landscapeNow && !tall(videoW, videoH);
    }
}
