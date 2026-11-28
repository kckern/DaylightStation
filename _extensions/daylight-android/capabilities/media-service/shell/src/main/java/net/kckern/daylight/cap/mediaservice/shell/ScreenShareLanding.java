package net.kckern.daylight.cap.mediaservice.shell;

/**
 * When a video shared to a SCREEN has landed on the phone's Now playing: the screen holds the item and
 * the job is ready (or streaming) and the screen's position has started to move. A screen reports the
 * item while it still shows its own intro (about 9 s of the fetch), so the item alone is not landing:
 * until then the Starting frame stays, with the video's title, channel and cover, the job's live line
 * and a bar that follows its progress. A screen that publishes position 0 all along hands over after
 * {@link #HAND_OVER_MS} ready. Pure.
 */
final class ScreenShareLanding {
    private ScreenShareLanding() { }

    static final long HAND_OVER_MS = 10_000;

    /**
     * @param holdsItem the screen's player holds this share's item
     * @param kind      the job's state now
     * @param positionMs the screen's reported position
     * @param readyForMs how long the job has read ready (-1 when not yet)
     */
    static boolean landed(boolean holdsItem, ShareJobState.Kind kind, long positionMs, long readyForMs) {
        if (!holdsItem) return false;
        if (kind != ShareJobState.Kind.READY && kind != ShareJobState.Kind.STREAMING) return false;
        return positionMs > 0 || readyForMs >= HAND_OVER_MS;
    }

    /** The Starting frame's bar: the job's fetch progress, full once it is ready, none while home is silent. */
    static float fraction(ShareJobState s) { return s.quickstart && s.kind == ShareJobState.Kind.FETCHING ? 0f : fraction(s.kind, s.progress); }

    static float fraction(ShareJobState.Kind kind, float progress) {
        switch (kind) {
            case READY: case STREAMING: return 1f;
            case FETCHING: return Math.max(0f, Math.min(1f, progress));
            default: return 0f;
        }
    }
}
