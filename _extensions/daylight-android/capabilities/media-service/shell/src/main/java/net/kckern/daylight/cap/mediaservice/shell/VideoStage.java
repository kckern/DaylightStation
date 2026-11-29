package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The video stage of Now playing, as pure state: what the cover's box shows for an item.
 *
 * <p>HIDDEN: not a video, or a screen is the target (the thumbnail stage stays; the surface is
 * never made). POSTER: the cover, until the first frame is drawn. PLAYING: the picture.
 * BUFFERING: the picture with a wait on it (only after a first frame: before one the poster
 * already covers the wait). ERROR: the poster under a plain message and a way to try again.
 *
 * <p>A new video, a new surface and turning from a screen back to this phone all start again
 * from the poster. Fed from the player's listener by the activity; no Android types here.
 */
final class VideoStage {
    enum State { HIDDEN, POSTER, PLAYING, BUFFERING, ERROR }

    /** The shape of a picture whose size is not known yet, and the limits of a believable one. */
    static final float DEFAULT_ASPECT = 16f / 9f;
    static final float MIN_ASPECT = 0.4f, MAX_ASPECT = 2.6f;

    /**
     * A surface that has been attached this long to a playing video with a known size is taken
     * to have drawn: the poster never stays over a picture if the first-frame event was missed.
     */
    static final long ASSUME_FRAME_MS = 2000;

    private boolean video, remote, firstFrame, buffering, error;
    private String item = "";
    private long attachedAt = -1;

    State state() {
        if (!video || remote) return State.HIDDEN;
        if (error) return State.ERROR;
        if (!firstFrame) return State.POSTER;
        return buffering ? State.BUFFERING : State.PLAYING;
    }

    /** Whether a surface should be attached for this item: a video, on this phone. */
    boolean wantsSurface() { return video && !remote; }

    /** Whether the cover (the poster) is out of the way: the picture is up. */
    boolean hidesPoster() {
        State s = state();
        return s == State.PLAYING || s == State.BUFFERING;
    }

    /** The current item: whether it is a video, whether a screen is the target, its id. Called on every render. */
    void setItem(boolean isVideo, boolean isRemote, String id) {
        String now = id == null ? "" : id;
        boolean was = wantsSurface();
        boolean changed = !now.equals(item);
        video = isVideo;
        remote = isRemote;
        item = now;
        if (!wantsSurface()) { reset(); return; }
        // From a screen, a non-video or a different item: the poster again until the new surface draws.
        if (!was || changed) reset();
    }

    void onFirstFrame() {
        if (!wantsSurface()) return;
        firstFrame = true;
        error = false;
    }

    void onBuffering(boolean on) { buffering = on; }

    /** The player is really playing, or ready, again: an error shown earlier is over (the same id may be a fresh try or other content). */
    void onPlaying() { if (wantsSurface()) error = false; }

    void onReady() { if (wantsSurface()) error = false; }

    /** The player moved to a media item (a new request even with the same id): the poster until it draws. */
    void onTransition() { if (wantsSurface()) tryAgain(); }

    void onError() { if (wantsSurface()) error = true; }

    /** Try again was tapped: the poster until a frame arrives. */
    void tryAgain() {
        error = false;
        firstFrame = false;
        buffering = false;
        attachedAt = -1;
    }

    /** A surface was attached to a controller (every connect): nothing has been drawn on it yet. */
    void surfaceAttached(long nowMs) {
        if (!wantsSurface()) return;
        firstFrame = false;
        attachedAt = nowMs;
    }

    /** Every tick: a surface that has been playing a sized video for a while has drawn it. */
    void onTick(boolean playing, boolean sizeKnown, long nowMs) {
        if (state() != State.POSTER) return;
        if (attachedAt < 0) { attachedAt = nowMs; return; }   // counting starts at the first tick of a poster
        if (playing && sizeKnown && nowMs - attachedAt >= ASSUME_FRAME_MS) onFirstFrame();
    }

    private void reset() {
        firstFrame = false;
        buffering = false;
        error = false;
        attachedAt = -1;
    }

    /** The picture's width over height: its size with its pixel shape, 16:9 until known, clamped. */
    static float aspect(int width, int height, float pixelRatio) {
        if (width <= 0 || height <= 0) return DEFAULT_ASPECT;
        float par = pixelRatio > 0f && !Float.isNaN(pixelRatio) && !Float.isInfinite(pixelRatio) ? pixelRatio : 1f;
        float a = width * par / height;
        return Math.max(MIN_ASPECT, Math.min(MAX_ASPECT, a));
    }

    /** The cover box's ratio (height over width, as AspectFrame takes it) for a picture of this size. */
    static float frameRatio(int width, int height, float pixelRatio) {
        return 1f / aspect(width, height, pixelRatio);
    }
}
