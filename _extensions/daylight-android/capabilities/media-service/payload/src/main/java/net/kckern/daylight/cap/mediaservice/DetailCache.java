package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * Now playing's track detail (the waveform and quality, the lyrics) answered from memory: the
 * phone's preloader asks for the tracks ahead, so a change of track paints them at once. A
 * bounded LRU with a time to live; "none" (no lyrics, no analysis) is an answer and is kept
 * too. Failures (home unreachable, a refusal other than 404) are never kept. Thread-safe.
 */
final class DetailCache {
    static final int MAX = 64;
    static final long TTL_MS = 60 * 60_000L;

    /** The kept answer for "none". */
    static final JSONObject NONE = new JSONObject();

    private static final class Kept {
        final JSONObject value;
        final long at;
        Kept(JSONObject value, long at) { this.value = value; this.at = at; }
    }

    private final LongSupplier clock;
    private final int max;
    private final long ttlMs;
    private final Map<String, Kept> map;

    DetailCache(LongSupplier clock) { this(clock, MAX, TTL_MS); }

    DetailCache(LongSupplier clock, int max, long ttlMs) {
        this.clock = clock;
        this.max = max;
        this.ttlMs = ttlMs;
        this.map = new LinkedHashMap<String, Kept>(16, 0.75f, true) {
            @Override protected boolean removeEldestEntry(Map.Entry<String, Kept> e) { return size() > DetailCache.this.max; }
        };
    }

    static String levelsKey(String id, int samples) { return "levels|" + id + "|" + samples; }

    static String lyricsKey(String id) { return "lyrics|" + id; }

    /** A track's text (readalong): {text, etag} or {none, routeMissing?}, as the track-text op keeps it. */
    static String textKey(String id) { return "text|" + id; }

    /** The kept answer ({@link #NONE} for none), or null when there is none or it is older than the TTL. */
    synchronized JSONObject get(String key) {
        Kept e = map.get(key);
        if (e == null) return null;
        if (clock.getAsLong() - e.at > ttlMs) { map.remove(key); return null; }
        return e.value;
    }

    /** Keeps {@code value} (null keeps "none"). */
    synchronized void put(String key, JSONObject value) { map.put(key, new Kept(value == null ? NONE : value, clock.getAsLong())); }

    synchronized int size() { return map.size(); }
}
