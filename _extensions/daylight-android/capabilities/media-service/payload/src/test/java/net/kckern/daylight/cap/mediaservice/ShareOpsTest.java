package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.Arrays;

/** The share ops (status, retry), the ephemeral rule, and how a share item resolves. */
public class ShareOpsTest {
    private static final String JOB = "s0123456789ab";
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> 1_000_000L, x -> { });
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private JSONObject status(String job) throws Exception {
        return cap.call(new JSONObject().put("op", "share-status").put("jobId", job)).body;
    }

    private JSONObject retry(String job, String target) throws Exception {
        JSONObject r = new JSONObject().put("op", "share-retry").put("jobId", job);
        if (target != null) r.put("target", target);
        return cap.call(r).body;
    }

    @Test public void aStatusIsPassedOnAsOk() throws Exception {
        api.shareStatusBody = "{\"id\":\"" + JOB + "\",\"state\":\"downloading\",\"progress\":0.4,\"title\":\"A clip\"}";
        JSONObject r = status(JOB);
        assertTrue(r.getBoolean("ok"));
        assertEquals("ok", r.getString("result"));
        assertEquals(0.4, r.getJSONObject("job").getDouble("progress"), 0.0001);
        assertEquals(Arrays.asList("shareStatus " + JOB), api.calls);
    }

    @Test public void aGoneJobAnswers404OrABadId() throws Exception {
        api.shareStatusCode = 404;
        api.shareStatusBody = "{\"state\":\"gone\"}";
        assertEquals("gone", status(JOB).getString("result"));
    }

    @Test public void aRefusedRequestIsAnErrorNotAGoneJob() throws Exception {
        // Only a 404 means the job is gone; a 400 (the server did not understand us) must not read as "too old".
        for (int code : new int[] { 400, 500, 502, 503 }) {
            api.shareStatusCode = code;
            api.shareStatusBody = "{\"error\":\"x\"}";
            JSONObject r = status(JOB);
            assertEquals("http " + code, "error", r.getString("result"));
            assertEquals(code, r.getInt("http"));
        }
    }

    @Test public void aServerErrorOrAnUnreadableBodyIsAnError() throws Exception {
        api.shareStatusCode = 503;
        api.shareStatusBody = "oops";
        JSONObject r = status(JOB);
        assertTrue(r.getBoolean("ok"));
        assertEquals("error", r.getString("result"));
        assertEquals(503, r.getInt("http"));
        api.shareStatusCode = 200;
        api.shareStatusBody = "<html>proxy page</html>";
        assertEquals("error", status(JOB).getString("result"));
    }

    @Test public void homeBeingUnreachableIsNotAnOkAnswer() throws Exception {
        api.down = true;
        assertFalse(status(JOB).getBoolean("ok"));
    }

    @Test public void aForgedJobIdIsRefusedWithoutACall() throws Exception {
        for (String bad : new String[] { "../x", "S0123456789ab", "s0123456789a", "s0123456789abc", "", "plex:1" }) {
            assertFalse(bad, status(bad).getBoolean("ok"));
            assertFalse(bad, retry(bad, null).getBoolean("ok"));
        }
        assertTrue(api.calls.isEmpty());
        assertTrue(api.shareRetries.isEmpty());
        assertFalse("a forged target", retry(JOB, "a/b").getBoolean("ok"));
        assertTrue(api.shareRetries.isEmpty());
    }

    @Test public void aRetryAnswersTheNewJob() throws Exception {
        api.shareRetryBody = "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s111111111111\",\"target\":\"screen-a\","
                + "\"reused\":false,\"previousJobId\":\"" + JOB + "\"}";
        JSONObject r = retry(JOB, "screen-a");
        assertEquals("ok", r.getString("result"));
        assertEquals("s111111111111", r.getString("jobId"));
        assertEquals("screen-a", r.getString("target"));
        assertFalse(r.getBoolean("reused"));
        assertEquals(Arrays.asList(JOB + " screen-a"), api.shareRetries);
    }

    @Test public void aRetryWithNoTargetKeepsTheJobsOwn() throws Exception {
        api.shareRetryBody = "{\"jobId\":\"" + JOB + "\",\"target\":\"phone\",\"reused\":true}";
        JSONObject r = retry(JOB, null);
        assertTrue(r.getBoolean("reused"));
        assertEquals(Arrays.asList(JOB + " "), api.shareRetries);
    }

    @Test public void retryErrorsAreMappedToWhatTheShellCanUse() throws Exception {
        api.shareRetryCode = 404;
        api.shareRetryBody = "{\"state\":\"gone\",\"failure\":\"stale\"}";
        JSONObject gone = retry(JOB, null);
        assertEquals("gone", gone.getString("result"));
        assertEquals("stale", gone.getString("failure"));

        api.shareRetryBody = "<html>Cannot POST</html>";
        assertEquals("an older server has no retry route", "unsupported", retry(JOB, null).getString("result"));

        api.shareRetryCode = 400;
        api.shareRetryBody = "{\"error\":\"unknown target\"}";
        JSONObject refused = retry(JOB, "screen-a");
        assertEquals("refused", refused.getString("result"));
        assertEquals("unknown target", refused.getString("error"));

        api.shareRetryCode = 429;
        api.shareRetryBody = "{\"error\":\"too many retries\"}";
        assertEquals("busy", retry(JOB, null).getString("result"));

        api.shareRetryCode = 415;
        api.shareRetryBody = "";
        assertEquals("error", retry(JOB, null).getString("result"));
        api.shareRetryCode = 500;
        assertEquals("error", retry(JOB, null).getString("result"));
    }

    @Test public void aPlaylistsStatusIsItsCurrentItemsJobWithItsPlace() throws Exception {
        api.sharePlaylistBody = "{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":2,\"target\":\"office\",\"items\":["
                + "{\"index\":0,\"contentId\":\"share:pl-1a2b3c4d:0\",\"jobId\":\"s000000000001\"},{\"index\":1,\"contentId\":\"share:pl-1a2b3c4d:1\",\"jobId\":\"s000000000002\"}]}";
        api.shareStatusBody = "{\"state\":\"streaming\",\"title\":\"Two\"}";
        JSONObject r = cap.call(new JSONObject().put("op", "share-status").put("jobId", "share:pl-1a2b3c4d").put("held", "share:pl-1a2b3c4d:1")).body;
        assertEquals("ok", r.getString("result"));
        assertEquals("streaming", r.getJSONObject("job").getString("state"));
        assertEquals(1, r.getJSONObject("job").getJSONObject("playlist").getInt("index"));
        assertEquals(Arrays.asList("sharePlaylist pl-1a2b3c4d", "shareStatus s000000000002"), api.calls);
    }

    private static final String CANONICAL_PLAYLIST = "{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":3,\"target\":\"office\","
            + "\"canonicalContentId\":\"youtube:list/PLx\",\"items\":["
            + "{\"index\":0,\"contentId\":\"share:pl-1a2b3c4d:0\",\"canonicalContentId\":\"youtube:aaa\",\"jobId\":\"s000000000001\"},"
            + "{\"index\":1,\"contentId\":\"share:pl-1a2b3c4d:1\",\"canonicalContentId\":\"youtube:bbb\",\"jobId\":null,\"state\":\"failed\",\"failure\":\"unavailable\"},"
            + "{\"index\":2,\"contentId\":\"share:pl-1a2b3c4d:2\",\"canonicalContentId\":\"youtube:ccc\",\"jobId\":\"s000000000003\"}]}";

    @Test public void aPlaylistIsFollowedByTheScreensShareIndexAndItsOwnIds() throws Exception {
        api.sharePlaylistBody = CANONICAL_PLAYLIST;
        api.shareStatusBody = "{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"progress\":0.3}";
        JSONObject r = cap.call(new JSONObject().put("op", "share-status").put("jobId", "pl-1a2b3c4d")
                .put("heldIndex", 2).put("heldContentId", "youtube:ccc")).body;
        JSONObject job = r.getJSONObject("job");
        assertEquals(2, job.getJSONObject("playlist").getInt("index"));
        assertEquals(Arrays.asList("sharePlaylist pl-1a2b3c4d", "shareStatus s000000000003"), api.calls);
        assertEquals("youtube:ccc", job.getString("canonicalContentId"));
        assertEquals("youtube:list/PLx", job.getString("playlistContentId"));
        assertEquals("the refused item, by both its ids", "[\"youtube:bbb\",\"share:pl-1a2b3c4d:1\"]", job.getJSONArray("unavailable").toString());
        assertTrue(job.getBoolean("quickstart"));
    }

    @Test public void theShownVideoWinsOverAStaleIndexHint() throws Exception {
        api.sharePlaylistBody = CANONICAL_PLAYLIST;
        api.shareStatusBody = "{\"state\":\"ready\"}";
        JSONObject r = cap.call(new JSONObject().put("op", "share-status").put("jobId", "pl-1a2b3c4d")
                .put("heldIndex", 0).put("heldContentId", "youtube:ccc")).body;
        assertEquals(2, r.getJSONObject("job").getJSONObject("playlist").getInt("index"));
    }

    @Test public void aJobsOwnIdIsKeptForAPlayAfterHomeForgetsTheJob() throws Exception {
        ShareCanonical.clearForTests();
        api.shareStatusBody = "{\"id\":\"" + JOB + "\",\"state\":\"ready\",\"canonicalContentId\":\"youtube:abc123\"}";
        status(JOB);
        assertEquals("youtube:abc123", ShareCanonical.of("share:" + JOB));
        ShareCanonical.clearForTests();
    }

    @Test public void aPlaylistItemWithNoJobYetAsksNoJobAndReadsAsStarting() throws Exception {
        api.sharePlaylistBody = "{\"id\":\"pl-1a2b3c4d\",\"title\":\"Piano\",\"count\":1,\"items\":[{\"index\":0,\"contentId\":\"share:pl-1a2b3c4d:0\",\"jobId\":null,\"title\":\"One\"}]}";
        JSONObject r = status("pl-1a2b3c4d");
        assertEquals("downloading", r.getJSONObject("job").getString("state"));
        assertEquals(Arrays.asList("sharePlaylist pl-1a2b3c4d"), api.calls);
    }

    @Test public void aGonePlaylistIsGone() throws Exception {
        api.sharePlaylistCode = 404;
        api.sharePlaylistBody = "{\"state\":\"gone\"}";
        assertEquals("gone", status("pl-1a2b3c4d").getString("result"));
    }

    @Test public void playingAPlaylistItemAsksHomeToPlayItAndRefusesAnythingElse() throws Exception {
        api.responses.put("play share:pl-1a2b3c4d:2", "{\"contentId\":\"share:pl-1a2b3c4d:2\",\"mediaType\":\"video\",\"mediaUrl\":\"/x\"}");
        JSONObject r = cap.call(new JSONObject().put("op", "share-item-play").put("contentId", "share:pl-1a2b3c4d:2")).body;
        assertEquals("ok", r.getString("result"));
        assertEquals(Arrays.asList("play share:pl-1a2b3c4d:2"), api.calls);
        api.calls.clear();
        JSONObject bad = cap.call(new JSONObject().put("op", "share-item-play").put("contentId", "plex:12")).body;
        assertFalse(bad.getBoolean("ok"));
        assertTrue("no call for a forged id", api.calls.isEmpty());
        JSONObject gone = cap.call(new JSONObject().put("op", "share-item-play").put("contentId", "share:pl-1a2b3c4d:9")).body;
        assertEquals("refused", gone.getString("result"));
    }

    @Test public void aScreensThumbnailPathIsMadeAbsoluteAndOthersStay() throws Exception {
        JSONObject reply = new JSONObject("{\"ok\":true,\"snapshot\":{\"currentItem\":{\"thumbnail\":\"/api/v1/share/playlists/pl-1a2b3c4d/items/0/thumbnail\"},"
                + "\"queue\":{\"items\":[{\"thumbnail\":\"/api/v1/share/playlists/pl-1a2b3c4d/items/1/thumbnail\"},{\"thumbnail\":\"https://i.ytimg.com/a.jpg\"},{\"thumbnail\":\"/other/x.jpg\"},{}]}}}");
        ScreenThumbs.absolutize(reply, ref -> "https://kiosk.example" + ref);
        assertEquals("https://kiosk.example/api/v1/share/playlists/pl-1a2b3c4d/items/0/thumbnail",
                reply.getJSONObject("snapshot").getJSONObject("currentItem").getString("thumbnail"));
        org.json.JSONArray items = reply.getJSONObject("snapshot").getJSONObject("queue").getJSONArray("items");
        assertEquals("https://kiosk.example/api/v1/share/playlists/pl-1a2b3c4d/items/1/thumbnail", items.getJSONObject(0).getString("thumbnail"));
        assertEquals("https://i.ytimg.com/a.jpg", items.getJSONObject(1).getString("thumbnail"));
        assertEquals("/other/x.jpg", items.getJSONObject(2).getString("thumbnail"));
    }

    @Test public void aRateLimitedAskPausesThePollAndIsNotAnError() throws Exception {
        api.shareStatusCode = 429;
        api.shareRetryAfterMs = 60_000;
        api.shareStatusBody = "{\"error\":\"rate_limited\"}";
        JSONObject r = status(JOB);
        assertEquals("limited", r.getString("result"));
        assertEquals(60_000, r.getLong("retryAfterMs"));
        api.sharePlaylistCode = 429;
        api.shareRetryAfterMs = 0;
        JSONObject pl = status("pl-1a2b3c4d");
        assertEquals("limited", pl.getString("result"));
        assertEquals("a minute when the server named none", 60_000, pl.getLong("retryAfterMs"));
    }

    @Test public void aRetryAfterHeaderIsSecondsInMsAndCapped() {
        assertEquals(60_000, ShareReply.retryAfterMs("60"));
        assertEquals(120_000, ShareReply.retryAfterMs("9999"));
        assertEquals(0, ShareReply.retryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT"));
        assertEquals(0, ShareReply.retryAfterMs(null));
    }
}
