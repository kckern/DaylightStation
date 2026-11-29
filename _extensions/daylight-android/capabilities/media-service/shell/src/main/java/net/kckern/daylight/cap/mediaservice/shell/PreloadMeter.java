package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Measures each transition for the preload's hit rate: was the item prepared (its media, its
 * cover) when it became current, and how long from the tap (or the natural change) to sound.
 *
 * A natural change the player goes through still playing never turns isPlaying false, so no
 * "playing" follows it: it is watched for {@link #AUTO_WATCH_MS} instead. No buffering in that
 * time and it is recorded as gapless (ms 0) at {@link #settle}; buffering turns it into a gap,
 * measured from the change until sound resumes.
 * Pure, main thread: the service feeds it the tap, the transition, buffering, the first
 * "playing" and the settle check.
 */
final class PreloadMeter {
    /** A tap older than this when the item changes was not what changed it. */
    static final long TAP_WINDOW_MS = 3000;
    /** Sound later than this after the change is not counted against it (a pause, an error). */
    static final long GIVE_UP_MS = 30_000;
    /** A natural change that has not buffered this long after it is gapless. */
    static final long AUTO_WATCH_MS = 1000;

    /** How ready the item was when it became current. */
    enum Ready {
        /** Kept on this phone (the Keep store). */
        KEPT,
        /** Its whole file was in the preload cache. */
        WHOLE,
        /** Its start was. */
        START,
        /** Nothing of it was. */
        MISS
    }

    /** One finished measurement. */
    static final class Record {
        final String how;
        final Ready ready;
        final boolean cover;
        final long ms;
        final int hits, count;
        /** A natural change the player went through without stopping (no buffering): ms is 0. */
        final boolean gapless;

        Record(String how, Ready ready, boolean cover, long ms, int hits, int count, boolean gapless) {
            this.how = how; this.ready = ready; this.cover = cover; this.ms = ms; this.hits = hits; this.count = count;
            this.gapless = gapless;
        }

        boolean hit() { return ready != Ready.MISS; }

        /** A natural change (the last item ended). */
        boolean auto() { return "auto".equals(how); }
    }

    private long tapAt = -1;
    private String tapHow = "";
    private String pendingId;
    private long startedAt;
    private String how = "";
    private Ready ready = Ready.MISS;
    private boolean cover;
    /** A natural change still playing, being watched for buffering until watchUntil. */
    private boolean watching;
    private long watchUntil;
    private int hits, count;

    /** A skip was asked (Next, Previous, a queue row). */
    void tap(String how, long now) { tapAt = now; tapHow = how; }

    /**
     * The item {@code id} became current. {@code automatic} is a natural change (the last one
     * ended); a change soon after a tap is the tap's. {@code sounding}: the player is READY and
     * playing at the change (a natural change then is watched, see the class note).
     */
    void transition(String id, boolean automatic, Ready ready, boolean cover, boolean sounding, long now) {
        boolean tapped = !automatic && tapAt >= 0 && now - tapAt <= TAP_WINDOW_MS;
        pendingId = id;
        startedAt = tapped ? tapAt : now;
        how = automatic ? "auto" : tapped ? tapHow : "other";
        this.ready = ready;
        this.cover = cover;
        watching = automatic && sounding;
        watchUntil = now + AUTO_WATCH_MS;
        tapAt = -1;
    }

    /** The player went to buffering: a natural change being watched is a gap now, measured to sound. */
    void buffering(long now) {
        if (watching && now <= watchUntil) watching = false;
    }

    /**
     * The watch is over ({@code now} at or past the change plus {@link #AUTO_WATCH_MS}): the
     * gapless record when the natural change for {@code id} never buffered, else null.
     */
    Record settle(String id, long now) {
        if (!watching || pendingId == null || !pendingId.equals(id) || now < watchUntil) return null;
        watching = false;
        pendingId = null;
        return record(0, true);
    }

    /** Sound started for {@code id}: the record, or null when it is not the change measured. */
    Record playing(String id, long now) {
        if (pendingId == null || !pendingId.equals(id) || watching) return null;
        pendingId = null;
        long ms = now - startedAt;
        if (ms < 0 || ms > GIVE_UP_MS) return null;
        return record(ms, false);
    }

    private Record record(long ms, boolean gapless) {
        count++;
        if (ready != Ready.MISS) hits++;
        return new Record(how, ready, cover, ms, hits, count, gapless);
    }

    /**
     * The logcat line: "preload: next hit (whole, cover ready), tap to sound 205 ms; 4 of 5 hit",
     * "preload: auto hit (whole, cover ready), gapless; …" or "preload: auto miss (…), gap 340 ms; …".
     */
    static String line(Record r) {
        String timing = !r.auto() ? "tap to sound " + r.ms + " ms" : r.gapless ? "gapless" : "gap " + r.ms + " ms";
        return "preload: " + r.how + " " + (r.hit() ? "hit" : "miss") + " (" + r.ready.name().toLowerCase(java.util.Locale.ROOT)
                + ", cover " + (r.cover ? "ready" : "not ready") + "), " + timing + "; " + r.hits + " of " + r.count + " hit";
    }

    int hits() { return hits; }
    int count() { return count; }
}
