package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Where a screen's item is, for drawing, from the answers the phone polls. A screen that reports
 * {@code position: 0} for an item it plays (a shared video does, until the backend fixes it) must not
 * freeze the bar at 0:00 nor be taken for a stalled player: the bar counts on from when playing was
 * first seen at 0. A real position moves forward with the time since its answer; one that stays put
 * while playing is shown stuck. Pure: the caller passes the time.
 */
final class RemoteProgress {
    private String item = "";
    private boolean playing, moving, zeroRun;
    private long zeroSince, lastPosition = -1;

    /** An answer: which item, whether the screen says it plays, its reported position, and when. */
    void onAnswer(String itemKey, boolean isPlaying, long positionMs, long now) {
        boolean sameItem = itemKey != null && itemKey.equals(item);
        boolean wasPlaying = playing && sameItem;
        if (!sameItem) { item = itemKey == null ? "" : itemKey; zeroRun = false; lastPosition = -1; }
        playing = isPlaying;
        if (isPlaying && positionMs == 0) {
            if (!zeroRun) { zeroRun = true; zeroSince = now; }
            moving = true;
        } else {
            zeroRun = false;
            moving = isPlaying && !(wasPlaying && positionMs == lastPosition);
        }
        lastPosition = positionMs;
    }

    /** Whether the bar is carried forward now. */
    boolean moving() { return moving; }

    /**
     * Where to draw at {@code now}: for an answer {@code positionMs} that arrived at {@code answerAt},
     * counted on while moving, and capped at {@code durationMs} when known.
     */
    long positionAt(long now, long positionMs, long answerAt, long durationMs) {
        long at;
        if (zeroRun) at = Math.max(0, now - zeroSince);
        else at = moving ? positionMs + Math.max(0, now - answerAt) : positionMs;
        return durationMs > 0 ? Math.min(at, durationMs) : at;
    }
}
