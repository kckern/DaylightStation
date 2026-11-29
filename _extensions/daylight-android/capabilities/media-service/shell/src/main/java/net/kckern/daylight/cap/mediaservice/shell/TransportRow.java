package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A video's transport row, local or on a screen: Previous (restart, or the previous item within the
 * first 3 s when there is one), back 10 s, Play/Pause, forward 10 s, Next. Next is greyed, not
 * clickable and read "Next, unavailable" when nothing follows the current item (a share is a one-item
 * queue); the media notification and lock screen advertise it only when there is one. Pure.
 */
final class TransportRow {
    final boolean next;
    final String nextDescription, backDescription, forwardDescription;
    final long stepMs;

    private TransportRow(boolean next) {
        this.next = next;
        this.nextDescription = next ? "Next" : "Next, unavailable";
        this.backDescription = "Back 10 seconds";
        this.forwardDescription = "Forward 10 seconds";
        this.stepMs = CarControls.SEEK_STEP_MS;
    }

    /** {@code remote}: a screen's player (the same row; the rule for Next is the snapshot's queue). */
    static TransportRow forVideo(boolean hasNext, boolean remote) { return new TransportRow(hasNext); }

    /** Whether the screen's queue has something to go to after item {@code current} of {@code size}. */
    static boolean hasNext(int current, int size, String repeat) {
        if (current < 0 || size <= 0) return false;
        return current + 1 < size || ("all".equals(repeat) && size > 1);
    }

    /** Previous: the previous item within the first 3 s of this one when there is one, else a restart of this one. */
    static boolean previousGoesToPreviousItem(long positionMs, boolean hasPrevious) {
        return hasPrevious && positionMs <= 3_000;
    }

    /** Whether the media session offers Next: for a video only when something follows; anything else is the player's own word. */
    static boolean advertisesNext(boolean video, boolean hasNext) { return !video || hasNext; }
}
