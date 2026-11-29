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

/** A share is ephemeral on the phone, and how a share item resolves. */
public class ShareItemTest {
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

    // ── C7: a share is ephemeral on the phone ─────────────────────────────────────

    @Test public void noProgressIsPostedForAShare() throws Exception {
        String id = "share:" + JOB;
        for (long at = 0; at <= 60_000; at += 15_000) {
            cap.call(new JSONObject().put("op", "event").put("id", id).put("title", "A clip").put("positionMs", at)
                    .put("durationMs", 120_000).put("state", "playing"));
        }
        cap.call(new JSONObject().put("op", "event").put("id", id).put("positionMs", 120_000).put("durationMs", 120_000).put("state", "ended"));
        assertTrue("nothing was reported home", api.logged.isEmpty());
    }

    @Test public void anOrdinaryItemStillReports() throws Exception {
        cap.call(new JSONObject().put("op", "event").put("id", "plex:9").put("title", "Song").put("positionMs", 30_000)
                .put("durationMs", 120_000).put("state", "playing"));
        assertFalse(api.logged.isEmpty());
    }

    @Test public void aReadyShareResolvesToItsVideoFile() throws Exception {
        api.responses.put("play share:" + JOB, "{\"id\":\"share:" + JOB + "\",\"title\":\"A clip\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/api/v1/share/jobs/" + JOB + "/media\",\"thumbnail\":\"/api/v1/share/jobs/" + JOB + "/thumb\","
                + "\"duration\":95,\"metadata\":{\"format\":\"video\",\"mimeType\":\"video/mp4\",\"ephemeral\":true}}");
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:share:" + JOB), -1, false, api, Backend.from(core), "s");
        assertEquals(1, r.tracks.size());
        Track t = r.tracks.get(0);
        assertTrue(t.video);
        assertEquals("share:" + JOB, t.id);
        assertEquals("https://kiosk.example/api/v1/share/jobs/" + JOB + "/media", t.url);
        assertEquals("A clip", t.title);
        assertEquals(95_000, t.durationMs);
        assertEquals("a file with no resume point", 0, r.startPositionMs);
    }

    @Test public void aStreamingShareTakesItsMimeFromTheFormat() throws Exception {
        api.responses.put("play share:" + JOB, "{\"id\":\"share:" + JOB + "\",\"title\":\"A clip\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/api/v1/proxy/youtube/hls/abc.m3u8\",\"metadata\":{\"format\":\"hls_video\",\"ephemeral\":true}}");
        Track t = Resolver.resolve(Arrays.asList("p:share:" + JOB), -1, false, api, Backend.from(core), "s").tracks.get(0);
        assertEquals("application/x-mpegURL", t.mime);
    }

    @Test public void anObjectValuedMediaUrlIsRead() throws Exception {
        api.responses.put("play share:" + JOB, "{\"id\":\"share:" + JOB + "\",\"title\":\"A clip\",\"mediaType\":\"video\","
                + "\"mediaUrl\":{\"url\":\"/api/v1/proxy/youtube/stream/abc\"},\"metadata\":{\"contentFormat\":\"video\"}}");
        Track t = Resolver.resolve(Arrays.asList("p:share:" + JOB), -1, false, api, Backend.from(core), "s").tracks.get(0);
        assertEquals("https://kiosk.example/api/v1/proxy/youtube/stream/abc", t.url);
        assertTrue(t.video);
    }

    @Test public void aShareIsNeverOnTheContinueOrRecentLists() throws Exception {
        // OfflineContinue and the hides list ignore it; the hide op does not record it.
        JSONObject r = cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "share:" + JOB).put("hidden", true)).body;
        assertTrue(r.getBoolean("ok"));
        assertTrue(api.hides.isEmpty());
        assertEquals(0, cap.recentLists().list().length());
    }
}
