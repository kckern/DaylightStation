package net.kckern.daylight.cap.mediaservice.shell;

/** Where a video's error is said: once, on the stage (the overlay), never also under it. Pure. */
final class VideoErrors {
    private VideoErrors() { }

    /** The stage's own overlay carries the message and Try again. */
    static boolean stageSaysIt(VideoStage.State state) { return state == VideoStage.State.ERROR; }

    /** The line under the stage for the player's error: gone when the stage says it. */
    static String lineBelow(VideoStage.State state, String playerErrorLine) {
        return stageSaysIt(state) ? "" : playerErrorLine == null ? "" : playerErrorLine;
    }

    /** The picture's surface is drawn: a video that is not hidden and has not failed (the overlay then covers a plain stage). */
    static boolean surfaceShows(VideoStage.State state) {
        return state != VideoStage.State.HIDDEN && state != VideoStage.State.ERROR;
    }
}
