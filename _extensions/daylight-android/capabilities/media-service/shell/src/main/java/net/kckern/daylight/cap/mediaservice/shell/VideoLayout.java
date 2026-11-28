package net.kckern.daylight.cap.mediaservice.shell;

/**
 * How Now playing lays out a video: the stage's geometry for the window it is in. Pure.
 *
 * <p>PORTRAIT_STAGE is today's layout (the cover's frame, 16:9 for a video; also what music
 * and spoken word keep in any window). LANDSCAPE_FULL: the picture fills the window,
 * aspect-fitted, with the top bar and the transport laid over it (they hide after
 * {@link #AUTO_HIDE_MS} while it plays, a tap brings them back) and the system bars out of
 * the way. A tall video can also be fullscreen in a portrait window by the user's flag.
 * PIP: the picture alone, in the small window.
 */
final class VideoLayout {
    private VideoLayout() { }

    enum Mode {
        PORTRAIT_STAGE, LANDSCAPE_FULL, PIP;

        /** The status and navigation bars are out of the way. */
        boolean immersive() { return this != PORTRAIT_STAGE; }

        /** The top bar and the deck are drawn over the picture, not beside it. */
        boolean overlaysControls() { return this == LANDSCAPE_FULL; }

        /** Nothing but the picture. */
        boolean hidesAllChrome() { return this == PIP; }

        /** Swipe down to close is for the portrait sheet: it would fight a tap on the picture here. */
        boolean allowsDismissSwipe() { return this == PORTRAIT_STAGE; }
    }

    /** What the fullscreen button does from where the window is. */
    enum Toggle { ENTER_LANDSCAPE, EXIT_LANDSCAPE, ENTER_PORTRAIT_FULL, EXIT_PORTRAIT_FULL }

    /** The orientation Now playing asked of the system and has not yet released. */
    enum Request { NONE, LANDSCAPE, PORTRAIT }

    /** The controls over the picture hide this long after the last touch. */
    static final long AUTO_HIDE_MS = 3000;

    /**
     * The stage's geometry. {@code fullscreen} is the user's flag; it fills a portrait window
     * only for a tall video (a wide one waits for the window to turn); the size is the
     * picture's (0 when not known yet: taken as wide).
     */
    static Mode of(String kind, boolean landscape, boolean fullscreen, boolean pip, int width, int height) {
        if (!MediaKind.VIDEO.equals(kind)) return Mode.PORTRAIT_STAGE;
        if (pip) return Mode.PIP;
        if (landscape) return Mode.LANDSCAPE_FULL;
        return fullscreen && tall(width, height) ? Mode.LANDSCAPE_FULL : Mode.PORTRAIT_STAGE;
    }

    /** What the button asks for: from landscape, back to portrait; from portrait, landscape (a tall video: just the full window). */
    static Toggle toggle(boolean landscape, boolean fullscreen, int width, int height) {
        if (landscape) return Toggle.EXIT_LANDSCAPE;
        if (tall(width, height)) return fullscreen ? Toggle.EXIT_PORTRAIT_FULL : Toggle.ENTER_PORTRAIT_FULL;
        // A wide picture in a portrait window with the flag set is a turn not yet made: tapping again cancels it.
        return fullscreen ? Toggle.EXIT_LANDSCAPE : Toggle.ENTER_LANDSCAPE;
    }

    /**
     * Whether the orientation request can be dropped (back to "whatever the sensor says"). A
     * portrait request is dropped once the window is portrait; never straight after setting
     * it (the fix Jellyfin's player carries). A landscape request is held while fullscreen
     * is wanted: dropping it would turn a phone held upright straight back.
     */
    static boolean releaseRequest(Request asked, boolean landscapeNow) {
        return asked == Request.PORTRAIT && !landscapeNow;
    }

    /** The overlaid controls fade out on their own only while the picture plays. */
    static boolean autoHides(Mode mode, boolean playing) { return mode.overlaysControls() && playing; }

    /** As above, never while a finger is dragging on them (a seek) or when TalkBack's touch exploration is on. */
    static boolean autoHides(Mode mode, boolean playing, boolean touchExploration, boolean dragging) {
        return autoHides(mode, playing) && !touchExploration && !dragging;
    }

    /** The window shows the picture: in the small window always, else when the cover stage is up with a video and no D-pad. */
    static boolean pictureShown(boolean inPip, VideoStage.State state, boolean stageIsArt, boolean padShown) {
        return inPip || (state != VideoStage.State.HIDDEN && stageIsArt && !padShown);
    }

    /**
     * The corner button: shown while fullscreen is on (to leave it, even over an error), else
     * over a picture that is there (not in error) on the cover stage; never in the small window.
     */
    static boolean showsFullscreenButton(Mode mode, boolean fullscreenFlag, VideoStage.State state, boolean stageIsArt) {
        if (mode == Mode.PIP) return false;
        if (mode == Mode.LANDSCAPE_FULL || fullscreenFlag) return true;
        return state != VideoStage.State.HIDDEN && state != VideoStage.State.ERROR && stageIsArt;
    }

    /**
     * The height of the player (stage and deck) when the top bar overlays it: the whole column
     * inside its padding. A weighted child gets no extra share from a negative margin, so the
     * height is given outright; 0 when the column has not been laid out (the weight stays).
     */
    static int overlaidPlayerHeight(int columnHeight, int paddingTop, int paddingBottom) {
        return columnHeight <= 0 ? 0 : Math.max(0, columnHeight - paddingTop - paddingBottom);
    }

    /** The ink over the picture (fullscreen, the small window) is white whatever the theme: the deck sits on a dark scrim over video. */
    static int overlayInk(Mode mode, int themeInk) { return mode.overlaysControls() || mode == Mode.PIP ? 0xffffffff : themeInk; }

    /** The muted ink over the picture. */
    static int overlayMuted(Mode mode, int themeMuted) { return mode.overlaysControls() || mode == Mode.PIP ? 0xccffffff : themeMuted; }

    /** The error overlay's content stays above the deck that overlays the bottom of the stage. */
    static int errorBottomInset(Mode mode, int deckHeight) { return mode.overlaysControls() ? Math.max(0, deckHeight) : 0; }

    /**
     * The picture's surface is handed to the player only once the window's layout is decided: a surface attached in
     * the portrait stage and moved a moment later into the fullscreen layer makes the codec flush and re-attach,
     * which a decoder can fail (the emulator's HEVC one did: a black picture). One attach, in the right place.
     */
    static boolean surfaceMayAttach(boolean layoutApplied, boolean wanted) { return layoutApplied && wanted; }

    /** Back leaves fullscreen before it closes the player. */
    static boolean backExitsFullscreen(Mode mode) { return mode == Mode.LANDSCAPE_FULL; }

    private static boolean tall(int width, int height) { return width > 0 && height > 0 && width < height; }

    /** Where the stage's frame sits in a stage taller than it: a video's against the deck below it, a cover's in the middle. */
    static int frameGravity(boolean video) {
        return video ? android.view.Gravity.CENTER_HORIZONTAL | android.view.Gravity.BOTTOM : android.view.Gravity.CENTER;
    }
}
