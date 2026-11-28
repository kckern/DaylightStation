package net.kckern.daylight.cap.widgets.shell;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class WatchingRowsTest {
    private static JSONObject row(String id) throws Exception {
        return new JSONObject().put("contentId", id).put("title", "T" + id).put("kind", "movie");
    }

    private static JSONArray rows(String... ids) throws Exception {
        JSONArray a = new JSONArray();
        for (String id : ids) a.put(row(id));
        return a;
    }

    @Test public void aRowTakenOutLeavesTheOthersInOrder() throws Exception {
        JSONArray out = WatchingRows.without(rows("plex:1", "plex:2", "plex:3"), "plex:2");
        assertEquals(2, out.length());
        assertEquals("plex:1", out.getJSONObject(0).getString("contentId"));
        assertEquals("plex:3", out.getJSONObject(1).getString("contentId"));
    }

    @Test public void anUndoPutsTheRowBackAtTheFrontOnce() throws Exception {
        JSONArray back = WatchingRows.with(rows("plex:1"), row("plex:2"));
        assertEquals("plex:2", back.getJSONObject(0).getString("contentId"));
        assertEquals(2, WatchingRows.with(back, row("plex:2")).length());
    }

    @Test public void theSectionIsDrawnOnlyWithRowsAndOnlyOnline() throws Exception {
        assertTrue(WatchingRows.drawn(true, rows("plex:1")));
        assertFalse("video cannot play offline: no row", WatchingRows.drawn(false, rows("plex:1")));
        assertFalse(WatchingRows.drawn(true, new JSONArray()));
        assertFalse(WatchingRows.drawn(true, null));
    }

    @Test public void theBarFillsToTheProgressAndNeverOverflows() throws Exception {
        assertEquals(0.25f, WatchingRows.fill(new JSONObject().put("progress", 0.25)), 0.001f);
        assertEquals(1f, WatchingRows.fill(new JSONObject().put("progress", 4)), 0.001f);
        assertEquals(0f, WatchingRows.fill(new JSONObject().put("progress", -1)), 0.001f);
        assertEquals(0f, WatchingRows.fill(new JSONObject()), 0.001f);
    }

    @Test public void anOfferHasNoBarAndARowWithNoPlaceHasNone() throws Exception {
        assertFalse(WatchingRows.hasBar(new JSONObject().put("upNext", true).put("progress", 0.0)));
        assertTrue(WatchingRows.hasBar(new JSONObject().put("progress", 0.3)));
        assertFalse("a row with no place has no bar", WatchingRows.hasBar(new JSONObject().put("progress", 0.0)));
    }

    @Test public void anEpisodeIsAWideStillAndAFilmAPoster() throws Exception {
        assertTrue(WatchingRows.still(new JSONObject().put("kind", "episode")));
        assertFalse(WatchingRows.still(new JSONObject().put("kind", "movie")));
        assertFalse(WatchingRows.still(new JSONObject()));
    }
}
