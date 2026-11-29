package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class SharePlaylistFollowTest {
    private static JSONArray items() throws Exception {
        return new JSONArray("[{\"index\":0,\"contentId\":\"share:pl-1a2b3c4d:0\",\"title\":\"A\",\"jobId\":\"s000000000001\",\"state\":\"ready\"},"
                + "{\"index\":1,\"contentId\":\"share:pl-1a2b3c4d:1\",\"title\":\"B\",\"jobId\":null,\"state\":\"pending\"},"
                + "{\"index\":2,\"contentId\":\"share:pl-1a2b3c4d:2\",\"title\":\"C\",\"jobId\":\"s000000000003\",\"state\":\"ready\"}]");
    }

    @Test public void bothFormsOfAPlaylistIdParseAndNothingElseDoes() {
        assertEquals("pl-1a2b3c4d", SharePlaylistFollow.idOf("pl-1a2b3c4d"));
        assertEquals("pl-1a2b3c4d", SharePlaylistFollow.idOf("share:pl-1a2b3c4d"));
        assertEquals("", SharePlaylistFollow.idOf("s0123456789ab"));
        assertEquals("", SharePlaylistFollow.idOf("pl-1A2B3C4D"));
        assertEquals("", SharePlaylistFollow.idOf("pl-1a2b3c4"));
        assertEquals("", SharePlaylistFollow.idOf("share:pl-1a2b3c4d:2"));
        assertEquals("", SharePlaylistFollow.idOf(null));
    }

    @Test public void theCurrentItemIsTheOneTheScreenHolds() throws Exception {
        assertEquals(2, SharePlaylistFollow.current(items(), "pl-1a2b3c4d", "share:pl-1a2b3c4d:2"));
        assertEquals(1, SharePlaylistFollow.current(items(), "pl-1a2b3c4d", "share:pl-1a2b3c4d:1"));
        // The phone's item frame names it without the prefix ("pl-<id>:<i>"): after Next it must follow item 2, not item 0.
        assertEquals(2, SharePlaylistFollow.current(items(), "pl-1a2b3c4d", "pl-1a2b3c4d:2"));
    }

    @Test public void withNothingHeldItIsTheFirstWithAJob() throws Exception {
        assertEquals(0, SharePlaylistFollow.current(items(), "pl-1a2b3c4d", ""));
        JSONArray late = new JSONArray("[{\"index\":0,\"jobId\":null},{\"index\":1,\"jobId\":\"s000000000002\"}]");
        assertEquals(1, SharePlaylistFollow.current(late, "pl-1a2b3c4d", null));
    }

    @Test public void anotherPlaylistsItemOrNoJobsFallsToTheFirstItem() throws Exception {
        assertEquals(0, SharePlaylistFollow.current(items(), "pl-1a2b3c4d", "share:pl-ffffffff:2"));
        JSONArray none = new JSONArray("[{\"index\":0,\"jobId\":null},{\"index\":1,\"jobId\":null}]");
        assertEquals(0, SharePlaylistFollow.current(none, "pl-1a2b3c4d", ""));
        assertEquals(-1, SharePlaylistFollow.current(new JSONArray(), "pl-1a2b3c4d", ""));
    }

    @Test public void theItemsJobIdIsTheOnlyJobFollowed() throws Exception {
        assertEquals("s000000000003", SharePlaylistFollow.jobOf(items(), 2));
        assertEquals("the screen has not created it yet", "", SharePlaylistFollow.jobOf(items(), 1));
        assertEquals("", SharePlaylistFollow.jobOf(items(), 9));
    }

    @Test public void theJobsStatusGetsItsPlaylistPlace() throws Exception {
        JSONObject playlist = new JSONObject("{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":3,\"target\":\"office\",\"items\":" + items() + "}");
        JSONObject job = new JSONObject("{\"state\":\"downloading\",\"progress\":0.5,\"title\":\"C\"}");
        JSONObject out = SharePlaylistFollow.statusFor(playlist, 2, job);
        assertEquals(0.5, out.getDouble("progress"), 0.001);
        assertEquals(2, out.getJSONObject("playlist").getInt("index"));
        assertEquals(3, out.getJSONObject("playlist").getInt("count"));
        assertEquals("Piano", out.getJSONObject("playlist").getString("title"));
        assertEquals("office", out.getString("target"));
    }

    @Test public void anItemWithNoJobYetReadsAsStartingWithNoDownload() throws Exception {
        JSONObject playlist = new JSONObject("{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":3,\"items\":" + items() + "}");
        JSONObject out = SharePlaylistFollow.statusFor(playlist, 1, null);
        assertEquals("downloading", out.getString("state"));
        assertTrue(out.getBoolean("quickstart"));
        assertEquals("B", out.getString("title"));
        assertEquals(1, out.getJSONObject("playlist").getInt("index"));
    }

    @Test public void aSupersededPlaylistReadsAsAFailedJob() throws Exception {
        JSONObject playlist = new JSONObject("{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":3,\"supersededBy\":\"pl-99999999\",\"items\":" + items() + "}");
        JSONObject out = SharePlaylistFollow.statusFor(playlist, 0, null);
        assertEquals("failed", out.getString("state"));
        assertEquals("superseded", out.getString("failure"));
    }
}
