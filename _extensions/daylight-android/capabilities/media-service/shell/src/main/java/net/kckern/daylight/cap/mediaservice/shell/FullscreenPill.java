package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The words of the fullscreen status pill. While the heal ladder is working (a refused source, a decoder swap, a
 * network retry) it says so with the ladder's own in-progress notice; "Couldn't play this video" only once the
 * ladder has given up (the stage is in ERROR and nothing is healing). Otherwise the status line. Pure.
 */
final class FullscreenPill {
    private FullscreenPill() { }

    static final String FAILED = "Couldn\u2019t play this video";

    /** The heal notice's words without its " \u00b7 m:ss" clock (nothing re-renders a stage while its picture is black, so the clock would freeze). */
    static String withoutClock(String notice) {
        if (notice == null) return "";
        int clock = notice.indexOf(" \u00b7 ");
        return clock < 0 ? notice : notice.substring(0, clock);
    }

    static String text(String healNotice, boolean stageError, String status) {
        // The ladder's notice carries a m:ss clock, but nothing re-renders the pill while the picture is black, so it
        // would sit frozen at 0:01: the pill says the words without the clock.
        if (healNotice != null && !healNotice.isEmpty()) return withoutClock(healNotice);
        if (stageError) return FAILED;
        return status == null ? "" : status;
    }
}
