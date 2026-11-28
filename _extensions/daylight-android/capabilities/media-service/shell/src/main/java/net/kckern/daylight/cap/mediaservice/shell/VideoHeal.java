package net.kckern.daylight.cap.mediaservice.shell;

/**
 * What Now playing says while the service is repairing a video's source (VideoErrorLadder): the
 * service owns the ladder and publishes it here, the screen reads the notice on every tick.
 */
final class VideoHeal {
    private VideoHeal() { }

    private static volatile VideoErrorLadder ladder;

    static void publish(VideoErrorLadder l) { ladder = l; }

    /** "Fixing this video… · m:ss" while a refusal is being repaired, else "". */
    static String notice() {
        VideoErrorLadder l = ladder;
        return l == null ? "" : l.notice();
    }
}
