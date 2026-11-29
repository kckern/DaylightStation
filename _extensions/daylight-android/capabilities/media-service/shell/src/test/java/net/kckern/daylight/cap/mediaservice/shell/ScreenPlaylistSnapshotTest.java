package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** A screen playing a YouTube playlist: its queue entries, Next, and the playlist as the secondary line. */
public class ScreenPlaylistSnapshotTest {
    private static ScreenSnapshot snapshot(int current) throws Exception {
        String items = "["
                + item("q1", 0, "One", "https://img/1.jpg") + ","
                + item("q2", 1, "Two", "https://img/2.jpg") + ","
                + item("q3", 2, "Three", "https://img/3.jpg") + "]";
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\",\"position\":5,"
                + "\"currentItem\":{\"contentId\":\"share:pl-1a2b3c4d:" + current + "\",\"queueItemId\":\"q" + (current + 1) + "\",\"title\":\"x\"},"
                + "\"queue\":{\"currentIndex\":" + current + ",\"items\":" + items + "}}}"));
    }

    private static String item(String qid, int i, String title, String thumb) {
        return "{\"queueItemId\":\"" + qid + "\",\"contentId\":\"share:pl-1a2b3c4d:" + i + "\",\"title\":\"" + title + "\",\"thumbnail\":\"" + thumb + "\","
                + "\"format\":\"hls_video\",\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":" + i + ",\"count\":3,\"title\":\"Piano lessons\"}}";
    }

    @Test public void theQueueEntriesCarryTheirTitlesAndThumbnails() throws Exception {
        ScreenSnapshot s = snapshot(0);
        assertEquals(3, s.entries.size());
        assertEquals("Two", s.entries.get(1).title);
        assertEquals("https://img/2.jpg", s.entries.get(1).thumbnail);
        assertTrue("a playlist item is a video", s.entries.get(1).video);
    }

    @Test public void nextIsEnabledWhenAnItemFollowsAndNotOnTheLast() throws Exception {
        ScreenSnapshot first = snapshot(0), last = snapshot(2);
        assertTrue(TransportRow.forVideo(first.current + 1 < first.entries.size(), true).next);
        assertFalse(TransportRow.forVideo(last.current + 1 < last.entries.size(), true).next);
    }

    @Test public void theCurrentItemNamesItsPlaylistAndPlaceAsTheSecondLine() throws Exception {
        ScreenSnapshot s = snapshot(2);
        assertEquals("3 of 3 \u00b7 Piano lessons", ScreenShareHint.byline(s.currentEntry(), "Office"));
        assertEquals("1 of 3 \u00b7 Piano lessons", ScreenShareHint.byline(snapshot(0).currentEntry(), "Office"));
    }

    @Test public void anItemOfNoPlaylistKeepsItsOwnByline() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"share:s0123456789ab\",\"queueItemId\":\"q1\",\"title\":\"x\",\"channel\":\"Chan\",\"provider\":\"youtube\"},"
                + "\"queue\":{\"currentIndex\":0,\"items\":[{\"queueItemId\":\"q1\",\"contentId\":\"share:s0123456789ab\",\"title\":\"x\"}]}}}"));
        assertEquals("Chan \u00b7 YouTube", ScreenShareHint.byline(s.currentEntry(), "Office"));
    }

    @Test public void aSkipToAnItemStillLoadingSaysWhichItemAndItsPlace() throws Exception {
        ScreenSnapshot loading = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"loading\",\"position\":0,"
                + "\"currentItem\":{\"contentId\":\"share:pl-1a2b3c4d:2\",\"queueItemId\":\"q3\",\"title\":\"Three\"},"
                + "\"queue\":{\"currentIndex\":2,\"items\":[" + item("q1", 0, "One", "https://img/1.jpg") + "," + item("q2", 1, "Two", "https://img/2.jpg") + "," + item("q3", 2, "Three", "https://img/3.jpg") + "]}}}"));
        assertEquals("Starting \u201cThree\u201d \u00b7 3 of 3", loading.statusLine("Office"));
        assertEquals("playing: no starting words", "", snapshot(2).statusLine("Office"));
    }
}
