package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.C;
import androidx.media3.datasource.cache.Cache;
import androidx.media3.datasource.cache.CacheEvictor;
import androidx.media3.datasource.cache.CacheSpan;

import java.util.Iterator;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Predicate;

/**
 * Least recently used out, for the preload cache only (never the Keep store, which has its
 * own cache and NoOpCacheEvictor). Media3's LeastRecentlyUsedCacheEvictor with two changes:
 * the limit is read each time (the configured size, smaller when storage runs low:
 * {@link #budget}), and spans of the items in the window now are evicted last, so caching
 * the fifth track never pushes out the first.
 */
final class PreloadEvictor implements CacheEvictor {
    /** Storage kept free beside the cache: past it the cache shrinks to what it holds less the shortfall. */
    static final long RESERVE_BYTES = 1024L * 1024L * 1024L;

    private final LongSupplier limit;
    private final Predicate<String> wanted;
    private final TreeSet<CacheSpan> lru = new TreeSet<>(PreloadEvictor::compare);
    private long size;

    PreloadEvictor(LongSupplier limit, Predicate<String> wanted) {
        this.limit = limit;
        this.wanted = wanted;
    }

    /**
     * The cache's limit now: the configured cap, but never eating into the last
     * {@link #RESERVE_BYTES} of free storage (what it holds already may stay up to that point).
     */
    static long budget(long capBytes, long freeBytes, long usedBytes) {
        if (freeBytes < 0) return capBytes;
        long room = usedBytes + freeBytes - RESERVE_BYTES;
        return Math.max(0, Math.min(capBytes, room));
    }

    synchronized long size() { return size; }

    @Override public boolean requiresCacheSpanTouches() { return true; }

    @Override public void onCacheInitialized() { }

    @Override public void onStartFile(Cache cache, String key, long position, long length) {
        if (length != C.LENGTH_UNSET) evict(length, cache::removeSpan);
    }

    @Override public void onSpanAdded(Cache cache, CacheSpan span) { added(span); evict(0, cache::removeSpan); }

    @Override public void onSpanRemoved(Cache cache, CacheSpan span) { removed(span); }

    @Override public void onSpanTouched(Cache cache, CacheSpan oldSpan, CacheSpan newSpan) {
        removed(oldSpan);
        added(newSpan);
        evict(0, cache::removeSpan);
    }

    synchronized void added(CacheSpan span) { if (lru.add(span)) size += span.length; }

    synchronized void removed(CacheSpan span) { if (lru.remove(span)) size -= span.length; }

    /**
     * Removes spans until {@code required} more bytes fit: the oldest outside the window first,
     * then the oldest in it. {@code remove} is the cache's removeSpan, which calls back
     * {@link #onSpanRemoved}; a span it did not take off the list is dropped here so the loop ends.
     */
    void evict(long required, Consumer<CacheSpan> remove) {
        while (true) {
            CacheSpan victim;
            synchronized (this) {
                if (size + required <= limit.getAsLong() || lru.isEmpty()) return;
                victim = null;
                for (Iterator<CacheSpan> it = lru.iterator(); it.hasNext(); ) {
                    CacheSpan s = it.next();
                    if (!wanted.test(s.key)) { victim = s; break; }
                }
                if (victim == null) victim = lru.first();
            }
            remove.accept(victim);
            synchronized (this) { if (lru.contains(victim)) removed(victim); }
        }
    }

    private static int compare(CacheSpan a, CacheSpan b) {
        if (a.lastTouchTimestamp != b.lastTouchTimestamp) return a.lastTouchTimestamp < b.lastTouchTimestamp ? -1 : 1;
        int byKey = a.key.compareTo(b.key);
        return byKey != 0 ? byKey : Long.compare(a.position, b.position);
    }
}
