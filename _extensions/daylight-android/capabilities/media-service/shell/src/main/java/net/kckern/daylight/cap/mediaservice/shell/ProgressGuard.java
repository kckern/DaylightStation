package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A debug-only switch that makes this phone post no playback progress (so a scratch item played
 * on an emulator that reaches the real household never lands in its media memory or ledger). On
 * only in a debuggable build, and only when {@code noProgress} is set in the {@code daylight.player}
 * prefs or the file {@code files/noprogress} exists; a release build ignores both. Pure.
 */
final class ProgressGuard {
    private ProgressGuard() { }

    static final String PREF = "noProgress";
    static final String FILE = "noprogress";

    static boolean suppressed(boolean debuggableBuild, boolean prefOn, boolean fileThere) {
        return debuggableBuild && (prefOn || fileThere);
    }
}
