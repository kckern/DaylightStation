package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import androidx.media3.datasource.cache.CacheSpan;

import org.junit.Test;

import java.io.File;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;

public class PreloadEvictorTest {
    private static final long GB = 1024L * 1024L * 1024L;

    private final AtomicLong limit = new AtomicLong(100);
    private final Set<String> wanted = new HashSet<>();
    private final PreloadEvictor evictor = new PreloadEvictor(limit::get, wanted::contains);
    private final List<String> removed = new ArrayList<>();

    private static CacheSpan span(String key, long length, long touched) {
        return new CacheSpan(key, 0, length, touched, new File("/x/" + key));
    }

    /** The cache's removeSpan: it calls back onSpanRemoved, as SimpleCache does. */
    private void remove(CacheSpan s) {
        removed.add(s.key);
        evictor.removed(s);
    }

    private void add(CacheSpan s) {
        evictor.added(s);
        evictor.evict(0, this::remove);
    }

    @Test public void theSizeIsTheSpansHeld() {
        add(span("a", 30, 1));
        add(span("b", 20, 2));
        assertEquals(50, evictor.size());
        evictor.removed(span("a", 30, 1));
        assertEquals(20, evictor.size());
        // A span removed twice is counted once.
        evictor.removed(span("a", 30, 1));
        assertEquals(20, evictor.size());
    }

    @Test public void theLeastRecentlyUsedGoesFirst() {
        add(span("a", 40, 1));
        add(span("b", 40, 2));
        add(span("c", 40, 3));
        assertEquals(java.util.Arrays.asList("a"), removed);
        assertEquals(80, evictor.size());
    }

    @Test public void aTouchMakesASpanRecent() {
        add(span("a", 40, 1));
        add(span("b", 40, 2));
        evictor.removed(span("a", 40, 1));
        evictor.added(span("a", 40, 5));
        add(span("c", 40, 6));
        assertEquals(java.util.Arrays.asList("b"), removed);
    }

    @Test public void theWindowIsEvictedLast() {
        wanted.add("a");
        add(span("a", 40, 1));
        add(span("b", 40, 2));
        add(span("c", 40, 3));
        // "a" is the oldest but is in the window: "b" goes instead.
        assertEquals(java.util.Arrays.asList("b"), removed);
        // Only window spans left over the limit: the oldest of them goes.
        wanted.add("c");
        wanted.add("d");
        add(span("d", 40, 4));
        assertEquals(java.util.Arrays.asList("b", "a"), removed);
    }

    @Test public void roomIsMadeBeforeAFileStarts() {
        add(span("a", 60, 1));
        evictor.evict(50, this::remove);
        assertEquals(java.util.Arrays.asList("a"), removed);
        assertEquals(0, evictor.size());
    }

    @Test public void aShrunkLimitEvictsAtTheNextAdd() {
        add(span("a", 40, 1));
        add(span("b", 40, 2));
        limit.set(50);
        add(span("c", 10, 3));
        assertEquals(java.util.Arrays.asList("a"), removed);
        assertEquals(50, evictor.size());
    }

    @Test public void aRemoverThatDoesNotCallBackStillEnds() {
        add(span("a", 60, 1));
        limit.set(10);
        List<String> seen = new ArrayList<>();
        evictor.evict(0, s -> seen.add(s.key));
        assertEquals(java.util.Arrays.asList("a"), seen);
        assertEquals(0, evictor.size());
    }

    @Test public void theBudgetKeepsAGigabyteOfStorageFree() {
        long cap = 512L * 1024 * 1024;
        assertEquals(cap, PreloadEvictor.budget(cap, 20 * GB, 0));
        // 1.2 GB free, 100 MB held: only 300 MB may be used in all.
        long mb = 1024L * 1024;
        assertEquals(300 * mb, PreloadEvictor.budget(cap, 1024 * mb + 200 * mb, 100 * mb));
        // Under the reserve: the cache shrinks below what it holds.
        assertEquals(50 * mb, PreloadEvictor.budget(cap, 1024 * mb - 50 * mb, 100 * mb));
        assertEquals(0, PreloadEvictor.budget(cap, 100 * mb, 100 * mb));
        // Unknown free space: the cap.
        assertEquals(cap, PreloadEvictor.budget(cap, -1, 0));
    }
}
