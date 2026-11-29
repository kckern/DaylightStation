package net.kckern.daylight.cap.mediaservice.shell;

/** When the fullscreen controls show and when they go: a tap toggles, 3 s of no touch hides them while it plays. Clock-injected, pure. */
final class OverlayTimer {
    static final long HIDE_AFTER_MS = 3000;

    private boolean shown;
    private long lastTouch;

    boolean shown() { return shown; }

    void show(long now) { shown = true; lastTouch = now; }

    void hide() { shown = false; }

    /** A tap on the picture. */
    void tap(long now) { if (shown) hide(); else show(now); }

    /** Any touch on the controls restarts the count. */
    void touch(long now) { lastTouch = now; }

    /** Whether the controls should go now. */
    boolean due(long now, boolean playing, boolean seeking, boolean sheetOpen, boolean touchExploration) {
        return shown && playing && !seeking && !sheetOpen && !touchExploration && now - lastTouch >= HIDE_AFTER_MS;
    }
}
