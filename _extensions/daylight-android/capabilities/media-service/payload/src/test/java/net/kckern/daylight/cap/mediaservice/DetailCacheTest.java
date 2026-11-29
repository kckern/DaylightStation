package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class DetailCacheTest {
    private long now = 0;

    @Test public void aMissIsNullAndAHitIsTheAnswer() throws Exception {
        DetailCache c = new DetailCache(() -> now);
        assertNull(c.get(DetailCache.lyricsKey("plex:1")));
        JSONObject a = new JSONObject().put("lines", 3);
        c.put(DetailCache.lyricsKey("plex:1"), a);
        assertSame(a, c.get(DetailCache.lyricsKey("plex:1")));
    }

    @Test public void noneIsKeptAsAnAnswer() {
        DetailCache c = new DetailCache(() -> now);
        c.put(DetailCache.lyricsKey("plex:2"), null);
        assertSame(DetailCache.NONE, c.get(DetailCache.lyricsKey("plex:2")));
    }

    @Test public void levelsAreKeyedBySampleCount() throws Exception {
        DetailCache c = new DetailCache(() -> now);
        c.put(DetailCache.levelsKey("plex:3", 96), new JSONObject());
        assertNotNull(c.get(DetailCache.levelsKey("plex:3", 96)));
        assertNull(c.get(DetailCache.levelsKey("plex:3", 16)));
    }

    @Test public void anAnswerOlderThanTheTtlIsGone() throws Exception {
        DetailCache c = new DetailCache(() -> now);
        c.put("k", new JSONObject());
        now = DetailCache.TTL_MS;
        assertNotNull(c.get("k"));
        now = DetailCache.TTL_MS + 1;
        assertNull(c.get("k"));
        assertEquals(0, c.size());
    }

    @Test public void itIsBoundedLeastRecentlyUsedOut() throws Exception {
        DetailCache c = new DetailCache(() -> now, 3, DetailCache.TTL_MS);
        c.put("a", new JSONObject());
        c.put("b", new JSONObject());
        c.put("c", new JSONObject());
        assertNotNull(c.get("a"));   // a is now the most recent
        c.put("d", new JSONObject());
        assertEquals(3, c.size());
        assertNull("b was the least recently used", c.get("b"));
        assertNotNull(c.get("a"));
        assertEquals(64, DetailCache.MAX);
    }
}
