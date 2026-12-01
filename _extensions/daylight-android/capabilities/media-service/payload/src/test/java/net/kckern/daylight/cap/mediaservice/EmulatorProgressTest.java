package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.Http;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * An emulator posts no progress unless a test opted in, and then never as the phone
 * (2026-12-01: an emulator's plays read as a second engine on the owner's phone).
 */
public class EmulatorProgressTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();
    private long now = 30_000;
    private boolean optedIn;

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> now, id -> { });
        cap.emulator = true;
        cap.progressOptIn = () -> optedIn;
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private void play(String id, long positionMs) throws Exception {
        cap.call(new JSONObject().put("op", "event").put("id", id).put("title", id)
                .put("positionMs", positionMs).put("durationMs", 3_600_000).put("state", "playing"));
    }

    // ── the rules ──

    @Test public void aDeviceAlwaysPostsAnEmulatorOnlyWhenOptedIn() {
        assertTrue(EmulatorProgress.posts(false, false));
        assertTrue(EmulatorProgress.posts(false, true));
        assertFalse(EmulatorProgress.posts(true, false));
        assertTrue(EmulatorProgress.posts(true, true));
    }

    @Test public void anEmulatorsSessionAndDeviceAreItsOwn() {
        assertEquals("phone-ab12cd34", EmulatorProgress.sessionId(false, "ab12cd34"));
        assertEquals("phone-emulator-ab12cd34", EmulatorProgress.sessionId(true, "ab12cd34"));
        assertNull("a device keeps its ordinary header", EmulatorProgress.deviceHeader(false, "phone"));
        assertEquals("the id its inbox polls as", "fleet:phone-emulator", EmulatorProgress.deviceHeader(true, "phone"));
        assertNull(EmulatorProgress.deviceHeader(true, ""));
    }

    // ── the capability ──

    @Test public void anEmulatorNotOptedInPostsNothingAndQueuesNothing() throws Exception {
        play("plex:11", 30_000);
        now = 60_000;
        play("plex:11", 60_000);
        assertTrue("no play/log", api.logged.isEmpty());
        assertFalse(cap.postsProgress());
        assertTrue("nothing queued to go out later", cap.pending().waiting().isEmpty());
        assertNotNull("the place is kept on this install", cap.positions().get("plex:11"));
    }

    @Test public void anEmulatorNotOptedInSendsNothingKeptFromBefore() throws Exception {
        cap.pending().keep(new JSONObject().put("assetId", "plex:5").put("seconds", 50).put("sessionId", "phone-0000aaaa"));
        cap.start();
        Thread.sleep(300);
        assertTrue(api.logged.isEmpty());
        assertEquals("left as it was", 1, cap.pending().waiting().size());
    }

    @Test public void anEmulatorOptedInReportsUnderItsOwnSession() throws Exception {
        optedIn = true;
        play("plex:11", 30_000);
        assertEquals(1, api.logged.size());
        String session = api.logged.get(0).getString("sessionId");
        assertTrue(session, session.matches("phone-emulator-[0-9a-f]{8}"));
    }

    @Test public void aDeviceIsUnchanged() throws Exception {
        cap.emulator = false;
        play("plex:11", 30_000);
        assertEquals(1, api.logged.size());
        assertTrue(api.logged.get(0).getString("sessionId").matches("phone-[0-9a-f]{8}"));
        assertTrue(cap.postsProgress());
    }

    @Test public void undoOfMarkFinishedPostsNoPlaceFromAnEmulator() throws Exception {
        api.responses.put("info plex:12", new JSONObject().put("metadata", new JSONObject().put("albumId", "10")).toString());
        api.responses.put("list plex:10 200 0", new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:12").put("itemType", "leaf"))).toString());
        cap.call(new JSONObject().put("op", "book-finished").put("contentId", "plex:12").put("finished", false)
                .put("restoreSeconds", 600).put("durationSeconds", 6000).put("title", "Part"));
        assertTrue(api.logged.isEmpty());
    }

    // ── the request ──

    @Test public void playLogCarriesTheEmulatorsDeviceOnlyWhenGivenOne() throws Exception {
        final List<Map<String, String>> headers = new ArrayList<>();
        Http http = new Http() {
            @Override public Reply get(String url) { throw new AssertionError("play/log is a POST"); }
            @Override public Reply postJson(String url, String json) { headers.add(null); return new Reply(200, "{}"); }
            @Override public Reply postJson(String url, String json, Map<String, String> h) { headers.add(h); return new Reply(200, "{}"); }
            @Override public Reply postFile(String url, String contentType, File file, Map<String, String> h) {
                throw new AssertionError("play/log is JSON");
            }
        };
        Backend backend = Backend.from(core);
        new BackendMediaApi(backend, http).log(new JSONObject());
        new BackendMediaApi(backend, http, "fleet:phone-emulator").log(new JSONObject());
        assertNull("a device: the ordinary X-Daylight-Device", headers.get(0));
        assertEquals("fleet:phone-emulator", headers.get(1).get("X-Daylight-Device"));
    }
}
