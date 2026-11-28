package net.kckern.daylight.cap.mediaservice.shell;

/** The cue for a seek on a screen that is held (PendingSeek): a soft pulse and one spoken announcement. Pure. */
final class SeekCue {
    private SeekCue() { }

    /** Whether the status line says a seek is pending. */
    static boolean seeking(String line) { return line != null && line.startsWith("Seeking to "); }

    /**
     * What TalkBack is told when the status line changes from {@code before} to {@code now}: once per
     * target, and the plain word when the screen did not move; null when nothing new.
     */
    static String announcement(String before, String now) {
        if (now == null || now.isEmpty() || now.equals(before)) return null;
        if (seeking(now)) return now.endsWith("\u2026") ? now.substring(0, now.length() - 1) : now;
        if (now.startsWith("The screen didn\u2019t move")) return now;
        return null;
    }
}
