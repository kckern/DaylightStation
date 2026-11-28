package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** A video is never kept: a keep by container id (the entry points that take only an id) holds only audio. */
public class KeepVideoTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> 1_795_757_000_000L, x -> { });
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private static JSONObject video(String id) throws Exception {
        return new JSONObject().put("contentId", id).put("title", "E").put("mediaType", "hls_video")
                .put("mediaUrl", "/api/v1/proxy/plex/stream/" + id.substring(5)).put("duration", 1500);
    }

    private static JSONObject song(String id) throws Exception {
        return new JSONObject().put("contentId", id).put("title", "S").put("mediaType", "audio")
                .put("mediaUrl", "/api/v1/proxy/plex/stream/" + id.substring(5)).put("duration", 200);
    }

    private JSONObject keep(String id) throws Exception {
        return cap.call(new JSONObject().put("op", "keep").put("id", id).put("mode", "keep")).body;
    }

    @Test public void aVideoOnlyContainerIsNotKeptAndNothingIsWritten() throws Exception {
        api.responses.put("queue plex:900", new JSONObject().put("items", new JSONArray().put(video("plex:901")).put(video("plex:902"))).toString());
        JSONObject k = keep("c:plex:900");
        assertFalse(k.toString(), k.optBoolean("ok"));
        assertEquals("not_found", k.optString("error"));
        assertTrue("the reason is the video, so the words can say so", k.optBoolean("video"));
        assertTrue(cap.kept().list().isEmpty());
        assertNull(cap.kept().get("plex:900"));
    }

    @Test public void aMixedListKeepsOnlyItsAudio() throws Exception {
        api.responses.put("queue plex:910", new JSONObject().put("items", new JSONArray().put(song("plex:911")).put(video("plex:912")).put(song("plex:913"))).toString());
        api.responses.put("list plex:910 1 0", new JSONObject().put("title", "Mixed").put("items", new JSONArray()).toString());
        JSONObject k = keep("c:plex:910");
        assertTrue(k.toString(), k.optBoolean("ok"));
        JSONArray tracks = k.getJSONArray("tracks");
        assertEquals(2, tracks.length());
        for (int i = 0; i < tracks.length(); i++) assertNotEquals("plex:912", tracks.getJSONObject(i).getString("id"));
    }
}
