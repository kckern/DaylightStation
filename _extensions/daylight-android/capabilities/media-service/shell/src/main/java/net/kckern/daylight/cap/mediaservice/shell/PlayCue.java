package net.kckern.daylight.cap.mediaservice.shell;

/** The play/pause button's cue: a spinner ring while a play or pause gap is open (its words come from PlayerIntents.playPause). Pure. */
final class PlayCue {
    private PlayCue() { }

    static boolean spins(String line) { return "Starting\u2026".equals(line) || "Pausing\u2026".equals(line); }
}
