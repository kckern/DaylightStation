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

    @Test public void anUndoPutsTheRowBackWhereItWas() throws Exception {
        JSONArray all = rows("plex:1", "plex:2", "plex:3");
        int at = WatchingRows.indexOf(all, "plex:2");
        assertEquals(1, at);
        JSONArray back = WatchingRows.with(WatchingRows.without(all, "plex:2"), row("plex:2"), at);
        assertEquals("plex:2", back.getJSONObject(1).getString("contentId"));
        assertEquals(3, back.length());
        assertEquals("a place past the end is the end", "plex:2", WatchingRows.with(rows("plex:1"), row("plex:2"), 9).getJSONObject(1).getString("contentId"));
        assertEquals(-1, WatchingRows.indexOf(all, "plex:9"));
    }

    @Test public void aRowTakenOutStaysOutOfARefreshWhileItsWriteIsInFlight() throws Exception {
        WatchingRows.Held held = new WatchingRows.Held();
        held.hold("plex:2", 1_000);
        JSONArray refreshed = held.filter(rows("plex:1", "plex:2"), 2_000);
        assertEquals("the refresh that crossed the mark does not flash it back", 1, refreshed.length());
        assertEquals("plex:1", refreshed.getJSONObject(0).getString("contentId"));
        assertEquals("after the hold home has surely heard", 2, held.filter(rows("plex:1", "plex:2"), 1_000 + WatchingRows.Held.HOLD_MS + 1).length());
    }

    @Test public void aRevertReleasesTheHold() throws Exception {
        WatchingRows.Held held = new WatchingRows.Held();
        held.hold("plex:2", 1_000);
        held.release("plex:2");
        assertEquals(2, held.filter(rows("plex:1", "plex:2"), 1_500).length());
    }

    /** Carry-on's real row: playhead 463 of 857 seconds. A tap starts there, whatever the queue item carries. */
    @Test public void aTapStartsWhereCarryOnSaysItWasLeft() throws Exception {
        assertEquals(463_000, WatchingRows.resumeAtMs(new JSONObject().put("playhead", 463).put("duration", 857)));
        assertEquals("an offer starts where home says", -1, WatchingRows.resumeAtMs(new JSONObject().put("upNext", true).put("playhead", 0)));
        assertEquals("no place, no explicit start", -1, WatchingRows.resumeAtMs(new JSONObject()));
    }
}
