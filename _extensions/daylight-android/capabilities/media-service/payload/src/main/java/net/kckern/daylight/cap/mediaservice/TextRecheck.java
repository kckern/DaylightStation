package net.kckern.daylight.cap.mediaservice;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * How often an automatic keep over a manual one asks home again for the collection's kept
 * texts: at most once per collection per hour (it arrives at every track change while
 * listening; the daily sync covers the rest). The hour counts from a pass that reached home:
 * one that stopped on home being away is asked again at the next track change. One pass per
 * collection at a time. Pure but for its own lock; in memory only.
 */
final class TextRecheck {
    static final long EVERY_MS = 60 * 60_000L;
    private final Map<String, Long> last = new HashMap<>();
    private final Set<String> running = new HashSet<>();

    /** Whether a pass over {@code collectionId}'s texts starts at {@code now}; when it does, it is running until {@link #done}. */
    synchronized boolean begin(String collectionId, long now) {
        if (collectionId == null || collectionId.isEmpty() || running.contains(collectionId)) return false;
        Long was = last.get(collectionId);
        if (was != null && now >= was && now - was < EVERY_MS) return false;
        running.add(collectionId);
        return true;
    }

    /** The keeper was shut down (stop): passes queued then never run their done(), so none is running now. */
    synchronized void clearRunning() {
        running.clear();
    }

    /** The pass ended; {@code reachedHome}: it got answers (the hour starts), else it stopped with home away. */
    synchronized void done(String collectionId, long now, boolean reachedHome) {
        if (collectionId == null) return;
        running.remove(collectionId);
        if (reachedHome) last.put(collectionId, now);
    }
}
