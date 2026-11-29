package net.kckern.daylight.cap.mediaservice.shell;

import net.kckern.daylight.shellkit.FailureWords.Cause;

/**
 * What a Movies or Shows level shows (Phase B1): loading until home has answered (never drawn as
 * empty), the rows, a plain empty level, or, with home away, "Needs a connection" with Try again.
 * Video is not kept on the phone, so there is nothing else to show in its place. Pure.
 */
final class VideoPage {
    enum State { LOADING, READY, EMPTY, NEEDS_CONNECTION, FAILED }

    private VideoPage() { }

    /** {@code cause} is why home did not answer (null when it did). */
    static State state(boolean answered, boolean ok, int rows, Cause cause) {
        if (!answered) return State.LOADING;
        if (ok) return rows > 0 ? State.READY : State.EMPTY;
        if (cause == Cause.STARTING) return State.LOADING;
        return cause == Cause.OFFLINE || cause == Cause.HOME_SLOW ? State.NEEDS_CONNECTION : State.FAILED;
    }

    /** How long a video level waits for home: a few seconds when the phone knows it has no network (the skeleton is not shown for 12 s before "Needs a connection"). */
    static long waitMs(boolean networkUp, long normalMs) {
        return networkUp ? normalMs : Math.min(normalMs, 2_500);
    }

    static String words(Cause cause) {
        switch (cause) {
            case OFFLINE: return "Needs a connection";
            case HOME_SLOW: return "Needs a connection \u00b7 " + net.kckern.daylight.shellkit.FailureWords.HOME_SLOW;
            default: return net.kckern.daylight.shellkit.FailureWords.line(cause);
        }
    }

    static boolean canTryAgain(Cause cause) {
        return cause == Cause.OFFLINE || cause == Cause.HOME_SLOW;
    }
}
