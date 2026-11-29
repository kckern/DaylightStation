package net.kckern.daylight.cap.mediaservice.shell;

/**
 * When Now playing asks about a shared video's job, and when it stops: the policy only, with
 * the clock passed in. A fetch is asked every 2 s; a failed ask backs off 2, 4, 8 s and no
 * slower; home gone for a minute, or a fetch past ten minutes, is given up on in plain words
 * (never an empty draw). This phone stops asking once the video is ready or streaming (it
 * plays it); a screen is watched for 45 s after the first ready, whatever the stage, as the wake can still fail. Pure.
 */
final class SharePoll {
    /** The delay that means "do not ask again". */
    static final long STOP = -1;

    static final long FETCH_MS = 2_000;
    static final long ERROR_FIRST_MS = 2_000;
    static final long ERROR_MAX_MS = 8_000;
    static final long SCREEN_WATCH_POLL_MS = 3_000;
    /** Home not answering for this long ends the poll. */
    static final long UNREACHABLE_BUDGET_MS = 60_000;
    /** A fetch not finished by now is called too slow. */
    static final long FETCH_BUDGET_MS = 600_000;
    /** A screen is watched this long after the video was first ready. */
    static final long SCREEN_WATCH_MS = 45_000;

    private final boolean screen;
    private long startedAt;

    SharePoll(boolean screenTarget) { this.screen = screenTarget; }

    void begin(long now) { startedAt = now; }

    boolean unreachableTooLong(ShareJobState s, long now) {
        return s.kind == ShareJobState.Kind.UNREACHABLE && s.errors > 0 && now - s.errorSince >= UNREACHABLE_BUDGET_MS;
    }

    boolean tooSlow(ShareJobState s, long now) {
        boolean fetching = s.kind == ShareJobState.Kind.FETCHING || s.kind == ShareJobState.Kind.UNREACHABLE;
        return fetching && now - startedAt >= FETCH_BUDGET_MS;
    }

    /** Milliseconds to the next ask, or {@link #STOP}. */
    long delay(ShareJobState s, long now) {
        switch (s.kind) {
            case FAILED:
            case GONE:
                return STOP;
            case READY:
            case STREAMING:
                // The backend's status says stage "play" for every ready job, so the stage never ends
                // the watch: a screen's wake can still fail the job after it was ready (screen-unreachable).
                if (!screen) return STOP;
                if (s.readyAt >= 0 && now - s.readyAt >= SCREEN_WATCH_MS) return STOP;
                return SCREEN_WATCH_POLL_MS;
            case UNREACHABLE: {
                if (unreachableTooLong(s, now) || tooSlow(s, now)) return STOP;
                long d = ERROR_FIRST_MS;
                for (int i = 1; i < s.errors && d < ERROR_MAX_MS; i++) d *= 2;
                return Math.min(d, ERROR_MAX_MS);
            }
            default:
                return tooSlow(s, now) ? STOP : FETCH_MS;
        }
    }
}
