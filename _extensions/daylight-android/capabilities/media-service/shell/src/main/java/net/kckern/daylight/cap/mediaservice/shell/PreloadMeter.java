package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Measures each transition for the preload's hit rate: was the item prepared (its media, its
 * cover) when it became current, and how long from the tap (or the natural change) to sound.
 * Pure, main thread: the service feeds it the tap, the transition and the first "playing".
 */
final class PreloadMeter {
    /** A tap older than this when the item changes was not what changed it. */
    static final long TAP_WINDOW_MS = 3000;
    /** Sound later than this after the change is not counted against it (a pause, an error). */
    static final long GIVE_UP_MS = 30_000;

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

        Record(String how, Ready ready, boolean cover, long ms, int hits, int count) {
            this.how = how; this.ready = ready; this.cover = cover; this.ms = ms; this.hits = hits; this.count = count;
        }

        boolean hit() { return ready != Ready.MISS; }
    }

    private long tapAt = -1;
    private String tapHow = "";
    private String pendingId;
    private long startedAt;
    private String how = "";
    private Ready ready = Ready.MISS;
    private boolean cover;
    private int hits, count;

    /** A skip was asked (Next, Previous, a queue row). */
    void tap(String how, long now) { tapAt = now; tapHow = how; }

    /**
     * The item {@code id} became current. {@code automatic} is a natural change (the last one
     * ended); a change soon after a tap is the tap's.
     */
    void transition(String id, boolean automatic, Ready ready, boolean cover, long now) {
        boolean tapped = !automatic && tapAt >= 0 && now - tapAt <= TAP_WINDOW_MS;
        pendingId = id;
        startedAt = tapped ? tapAt : now;
        how = automatic ? "auto" : tapped ? tapHow : "other";
        this.ready = ready;
        this.cover = cover;
        tapAt = -1;
    }

    /** Sound started for {@code id}: the record, or null when it is not the change measured. */
    Record playing(String id, long now) {
        if (pendingId == null || !pendingId.equals(id)) return null;
        pendingId = null;
        long ms = now - startedAt;
        if (ms < 0 || ms > GIVE_UP_MS) return null;
        count++;
        if (ready != Ready.MISS) hits++;
        return new Record(how, ready, cover, ms, hits, count);
    }

    int hits() { return hits; }
    int count() { return count; }
}
