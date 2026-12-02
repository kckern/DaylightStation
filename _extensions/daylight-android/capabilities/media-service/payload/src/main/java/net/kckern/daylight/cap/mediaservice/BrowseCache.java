package net.kckern.daylight.cap.mediaservice;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The last answer for each browse level, in memory. A level asked for again within
 * the fresh time is served without a request; one that cannot be loaded is served from
 * the last answer, however old (a video level excepted: its marks go stale); one never loaded fails, because an empty shelf would
 * read as an empty library. Pure: time comes in with each call.
 */
final class BrowseCache {
    interface Loader { List<MediaNode> load() throws Exception; }

    /** A level home answers as one JSON object (the text library, readalong B3). */
    interface JsonLoader { org.json.JSONObject load() throws Exception; }

    private static final class Kept {
        final List<MediaNode> nodes;
        final org.json.JSONObject json;
        final long loadedAtMs;
        Kept(List<MediaNode> nodes, long loadedAtMs) { this(nodes, null, loadedAtMs); }
        Kept(List<MediaNode> nodes, org.json.JSONObject json, long loadedAtMs) { this.nodes = nodes; this.json = json; this.loadedAtMs = loadedAtMs; }
    }

    private final long freshMs;
    private final LinkedHashMap<String, Kept> entries;

    BrowseCache(final int capacity, long freshMs) {
        this.freshMs = freshMs;
        // Access order: the level used longest ago is the one dropped.
        this.entries = new LinkedHashMap<String, Kept>(16, 0.75f, true) {
            @Override protected boolean removeEldestEntry(Map.Entry<String, Kept> eldest) { return size() > capacity; }
        };
    }

    /**
     * The kept list is read from the phone's own files in a moment; held for a minute it would
     * show a keep saved, ready or removed that long late (a car's "On this phone"). Every
     * other level comes from home and is worth holding.
     */
    static boolean cacheable(MediaId.Kind kind) {
        return kind != MediaId.Kind.KEPT;
    }

    List<MediaNode> get(String key, long nowMs, Loader loader) throws Exception {
        Kept known;
        synchronized (this) { known = entries.get(key); }
        if (known != null && known.nodes == null) known = null;   // a JSON level under the same key: not a list
        if (known != null && nowMs - known.loadedAtMs < freshMs && nowMs >= known.loadedAtMs) return known.nodes;
        List<MediaNode> loaded;
        try {
            loaded = Collections.unmodifiableList(new ArrayList<>(loader.load()));
        } catch (Exception unreachable) {
            // A video level carries watched marks and places: an old answer would say them wrongly, so it is never a stand-in.
            if (known != null && !key.startsWith(VIDEO_PREFIX)) return known.nodes;
            throw unreachable;
        }
        synchronized (this) { entries.put(key, new Kept(loaded, nowMs)); }
        return loaded;
    }

    /**
     * {@link #get} for a level that is one JSON object: fresh for the same time, the last
     * answer (however old) when it cannot be loaded, a failure when none was ever loaded.
     * The caller must not change what it is given (it is the kept answer).
     */
    org.json.JSONObject getJson(String key, long nowMs, JsonLoader loader) throws Exception {
        Kept known;
        synchronized (this) { known = entries.get(key); }
        if (known != null && known.json == null) known = null;
        if (known != null && nowMs - known.loadedAtMs < freshMs && nowMs >= known.loadedAtMs) return known.json;
        org.json.JSONObject loaded;
        try {
            loaded = loader.load();
            if (loaded == null) throw new java.io.IOException("no answer");
        } catch (Exception unreachable) {
            if (known != null && !key.startsWith(VIDEO_PREFIX)) return known.json;
            throw unreachable;
        }
        synchronized (this) { entries.put(key, new Kept(null, loaded, nowMs)); }
        return loaded;
    }

    /** The key prefix of a text library level (the text-browse and text-collections ops). */
    static final String TEXT_PREFIX = "t|";

    /** The key prefix of a video level (MediaServiceCapability): never served stale, dropped after a mark. */
    static final String VIDEO_PREFIX = "v|";

    /** Drops every level whose key starts with {@code prefix} (the video levels after Mark watched). */
    synchronized void invalidatePrefix(String prefix) {
        entries.keySet().removeIf(k -> k.startsWith(prefix));
    }

    /** Drops one level's answer (one that was only partly answered: asked again next time). */
    synchronized void forget(String key) { entries.remove(key); }

    /** Whether a list level is held under {@code key}, however old (without touching its place in the order). */
    synchronized boolean has(String key) {
        for (Map.Entry<String, Kept> e : entries.entrySet()) if (e.getKey().equals(key)) return e.getValue().nodes != null;
        return false;
    }

    synchronized int size() { return entries.size(); }

    synchronized void clear() { entries.clear(); }
}
