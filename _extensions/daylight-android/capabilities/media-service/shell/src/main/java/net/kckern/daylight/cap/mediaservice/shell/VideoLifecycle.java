package net.kckern.daylight.cap.mediaservice.shell;

import java.util.Locale;

/**
 * What leaving Now playing does to a video (the household's {@code media.videoBackground}):
 * {@code pip} (default) floats it in a small window, {@code pause} pauses it, {@code audio}
 * lets the sound go on with no picture. Pure.
 */
final class VideoLifecycle {
    private VideoLifecycle() { }

    enum Leave { NONE, PIP, PAUSE, KEEP_AUDIO }

    static final String PIP = "pip", PAUSE = "pause", AUDIO = "audio";

    /** The setting as one of the three words; anything else is the default, {@code pip}. */
    static String setting(String raw) {
        String s = raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
        return PAUSE.equals(s) || AUDIO.equals(s) ? s : PIP;
    }

    /**
     * What to do as the person leaves. Only a video that is playing is touched: a paused
     * video, music and spoken word are left as they are. {@code pip} falls back to pause when
     * the phone will not float it (an older Android, the feature off): a picture never plays on
     * behind a closed screen.
     */
    static Leave onLeave(String setting, boolean playing, boolean hasVideo, boolean pipAllowed) {
        if (!hasVideo || !playing) return Leave.NONE;
        switch (setting(setting)) {
            case PAUSE: return Leave.PAUSE;
            case AUDIO: return Leave.KEEP_AUDIO;
            default: return pipAllowed ? Leave.PIP : Leave.PAUSE;
        }
    }

    /**
     * With {@code pause}, the screen going away without a small window (a lock, an incoming call)
     * pauses a playing video too, as leaving does. {@code pip} and {@code audio} let the sound go on.
     */
    static boolean pausesOnStop(String setting, boolean playing, boolean hasVideo, boolean inPip) {
        return PAUSE.equals(setting(setting)) && playing && hasVideo && !inPip;
    }

    /** The screen stays on for a playing video while its picture is in view (in front, or in the PiP window). */
    static boolean keepsScreenOn(boolean playing, boolean video, boolean pictureInView) {
        return playing && video && pictureInView;
    }

    /**
     * The activity stopped while in picture-in-picture and was never resumed: the window was
     * closed (swiped away or its X), not expanded, so the video pauses.
     */
    static boolean pausesOnPipClosed(boolean inPip, boolean video, boolean resumed) {
        return inPip && video && !resumed;
    }

    /**
     * Whether the picture-in-picture window still has something to show: a video that plays, is
     * paused or buffers, or is being repaired or shows its error. A stopped or ended player, or an item
     * that is no longer a video, leaves a stale frame floating, so the window is closed.
     */
    static boolean keepsPip(boolean video, int playbackState, boolean error, boolean healing) {
        if (!video) return false;
        if (error || healing) return true;
        return playbackState == androidx.media3.common.Player.STATE_READY || playbackState == androidx.media3.common.Player.STATE_BUFFERING;
    }

    /** The app was opened again (a launcher or in-app intent reached Now playing) while it floats: leave the window. */
    static boolean reopenLeavesPip(boolean inPip) { return inPip; }
}
