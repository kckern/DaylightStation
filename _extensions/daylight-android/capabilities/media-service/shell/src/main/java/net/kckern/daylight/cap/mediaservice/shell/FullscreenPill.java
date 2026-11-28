package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The words of the fullscreen status pill. While the heal ladder is working (a refused source, a decoder swap, a
 * network retry) it says so with the ladder's own in-progress notice; "Couldn't play this video" only once the
 * ladder has given up (the stage is in ERROR and nothing is healing). Otherwise the status line. Pure.
 */
final class FullscreenPill {
    private FullscreenPill() { }

    static final String FAILED = "Couldn\u2019t play this video";

    static String text(String healNotice, boolean stageError, String status) {
        if (healNotice != null && !healNotice.isEmpty()) return healNotice;
        if (stageError) return FAILED;
        return status == null ? "" : status;
    }
}
