package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/**
 * A screen playing a share under the video's own id: the snapshot's currentItem.share is read into the entry, the
 * phone's hint and note follow the share, and a playlist item's frame follows currentItem.share.playlist.index.
 */
public class ScreenCanonicalShareTest {
    private static final String JOB = "s0123456789ab";

    private static ScreenSnapshot single(String share) throws Exception {
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\",\"position\":3,"
                + "\"currentItem\":{\"contentId\":\"youtube:qr0f6t2UbOo\",\"queueItemId\":\"q1\",\"title\":\"A clip\",\"format\":\"dash_video\""
                + (share == null ? "" : ",\"share\":" + share) + "},"
                + "\"queue\":{\"currentIndex\":0,\"items\":[{\"queueItemId\":\"q1\",\"contentId\":\"youtube:qr0f6t2UbOo\",\"title\":\"A clip\"}]},"
                + "\"controls\":{\"notes\":[{\"kind\":\"replaced\",\"label\":\"Replaced by Automation\",\"at\":\"2026-11-28T10:00:00Z\"}]}}}"));
    }

    private static ScreenSnapshot playlist(int current) throws Exception {
        StringBuilder items = new StringBuilder("[");
        for (int i = 0; i < 3; i++) {
            if (i > 0) items.append(',');
            items.append("{\"queueItemId\":\"q").append(i).append("\",\"contentId\":\"youtube:v").append(i).append("\",\"title\":\"T").append(i)
                    .append("\",\"share\":{\"jobId\":null,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":").append(i).append("}}}");
        }
        items.append(']');
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"loading\",\"position\":0,"
                + "\"currentItem\":{\"contentId\":\"youtube:v" + current + "\",\"queueItemId\":\"q" + current + "\",\"title\":\"T" + current + "\","
                + "\"share\":{\"jobId\":\"s000000000002\",\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":" + current + "},\"state\":\"downloading\",\"progress\":0.25}},"
                + "\"queue\":{\"currentIndex\":" + current + ",\"items\":" + items + "}}}"));
    }

    @Test public void theCurrentItemsShareIsReadAndMakesItAVideo() throws Exception {
        ScreenSnapshot.Entry e = single("{\"jobId\":\"" + JOB + "\",\"playlist\":null}").currentEntry();
        assertEquals("youtube:qr0f6t2UbOo", e.contentId);
        assertEquals(JOB, e.share.jobId);
        assertTrue(e.video);
        assertEquals(JOB, e.shareOf().jobId);
    }

    @Test public void theScreensProvisionalFrameIsReadFromItsSession() throws Exception {
        ScreenSnapshot.Entry e = single("{\"jobId\":\"" + JOB + "\",\"upgrade\":{\"progress\":0.37}}").currentEntry();
        assertTrue(e.share.upgrade);
        assertEquals(0.37f, e.share.upgradeProgress, 0.001f);
        ScreenSnapshot.Entry unknown = single("{\"jobId\":\"" + JOB + "\",\"upgrade\":{\"progress\":null}}").currentEntry();
        assertTrue(unknown.share.upgrade);
        assertEquals(-1f, unknown.share.upgradeProgress, 0f);
        assertFalse("absent: no upgrade pending", single("{\"jobId\":\"" + JOB + "\"}").currentEntry().share.upgrade);
    }

    @Test public void theSameVideoWithNoShareHasNone() throws Exception {
        ScreenSnapshot.Entry e = single(null).currentEntry();
        assertNull(e.share);
        assertNull(e.shareOf());
    }

    @Test public void aLegacyIdStillNamesItsShare() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"share:" + JOB + "\",\"queueItemId\":\"q1\",\"title\":\"A\"},\"queue\":{\"currentIndex\":0,\"items\":[{\"queueItemId\":\"q1\",\"contentId\":\"share:" + JOB + "\"}]}}}"));
        assertNull(s.currentEntry().share);
        assertEquals(JOB, s.currentEntry().shareOf().jobId);
        assertTrue(s.currentEntry().video);
    }

    @Test public void theReplacedNoteNamesTheShareUnderItsOwnId() throws Exception {
        ScreenSnapshot shared = single("{\"jobId\":\"" + JOB + "\"}");
        assertEquals("Shared from this phone", shared.noteLine(true));
        assertEquals("Replaced by Automation", single(null).noteLine(true));
    }

    @Test public void thePhonesHintFollowsTheShareNotTheId() throws Exception {
        ScreenShareHint.clearForTests();
        ScreenShareHint.put("share:" + JOB, "https://img.example/own.jpg", "Chan · YouTube");
        ScreenSnapshot.Entry ours = single("{\"jobId\":\"" + JOB + "\"}").currentEntry();
        assertEquals("share:" + JOB, ScreenShareHint.keyOf(ours));
        assertEquals("https://img.example/own.jpg", ScreenShareHint.art(ours));
        assertEquals("Chan · YouTube", ScreenShareHint.byline(ours, "Office"));
        ScreenSnapshot.Entry menu = single(null).currentEntry();
        assertNull("the menu's play of the same video is not this phone's share", ScreenShareHint.of(menu));
        ScreenShareHint.clearForTests();
    }

    @Test public void aPlaylistsItemsCarryTheirPlace() throws Exception {
        ScreenSnapshot s = playlist(1);
        ScreenSnapshot.Entry e = s.currentEntry();
        assertEquals("youtube:v1", e.contentId);
        assertEquals("pl-1a2b3c4d", e.share.playlistId);
        assertEquals(1, e.share.index);
        assertEquals("the current item's own share wins: its job is known", "s000000000002", e.share.jobId);
        assertEquals(0.25f, e.share.progress, 0.001f);
        assertEquals(2, s.entries.get(2).share.index);
        assertEquals("", s.entries.get(2).share.jobId);
    }

    @Test public void theItemFrameFollowsTheSharesIndexUnderTheVideosOwnId() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        ScreenSnapshot.Entry e = playlist(2).currentEntry();
        assertTrue(f.onPlayer(e.contentId, e.share, false, true, 0));
        assertEquals("pl-1a2b3c4d", f.pollPlaylist());
        assertEquals(2, f.heldIndex());
        assertEquals("youtube:v2", f.shownContentId());
        assertEquals("pl-1a2b3c4d:2", f.heldContentId());
        assertFalse("lands as it plays on", f.onPlayer(e.contentId, e.share, true, false, ItemStartingFrame.LAND_MS));
        assertEquals(-1, f.heldIndex());
        ShareRef next = ShareRef.of(null, "pl-1a2b3c4d", 0);
        assertTrue("a jump back is another item", f.onPlayer("youtube:v0", next, false, true, 0));
        assertEquals(0, f.heldIndex());
    }

    @Test public void theItemFrameIgnoresASingleShareAndAPlainVideo() {
        ItemStartingFrame f = new ItemStartingFrame();
        assertFalse(f.onPlayer("youtube:abc", ShareRef.of(JOB, null, -1), false, true, 0));
        assertFalse(f.onPlayer("youtube:abc", null, false, true, 0));
        assertTrue("the legacy id still works", f.onPlayer("share:pl-1a2b3c4d:1", null, false, true, 0));
        assertEquals("", f.shownContentId());
        assertEquals(1, f.heldIndex());
    }
}
