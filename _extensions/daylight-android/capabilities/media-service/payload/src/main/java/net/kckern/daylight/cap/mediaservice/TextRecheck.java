package net.kckern.daylight.cap.mediaservice;

import java.util.HashMap;
import java.util.Map;

/**
 * How often an automatic keep over a manual one asks home again for the collection's kept
 * texts: at most once per collection per hour (it arrives at every track change while
 * listening; the daily sync covers the rest). Pure but for its own lock; in memory only.
 */
final class TextRecheck {
    static final long EVERY_MS = 60 * 60_000L;
    private final Map<String, Long> last = new HashMap<>();

    /** Whether {@code collectionId}'s texts are due a recheck at {@code now}; when they are, the time is recorded. */
    synchronized boolean due(String collectionId, long now) {
        if (collectionId == null || collectionId.isEmpty()) return false;
        Long was = last.get(collectionId);
        if (was != null && now >= was && now - was < EVERY_MS) return false;
        last.put(collectionId, now);
        return true;
    }
}
