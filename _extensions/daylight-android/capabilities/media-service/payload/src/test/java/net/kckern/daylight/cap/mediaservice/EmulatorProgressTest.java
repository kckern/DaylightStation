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

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.Locale;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * An emulator writes nothing of the household's unless a test opted in, and every request
 * it makes names it, never the phone (2026-12-01: an emulator's plays read as a second
 * engine on the owner's phone). These run the capability's own HTTP client against a local
 * server, so the header wiring is what a build ships.
 */
public class EmulatorProgressTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    /** One request the local home saw. */
    static final class Seen {
        final String method, path, device, body;
        Seen(String method, String path, String device, String body) {
            this.method = method; this.path = path; this.device = device; this.body = body;
        }
        boolean write() { return !"GET".equals(method) && !"HEAD".equals(method); }
        @Override public String toString() { return method + " " + path + " [" + device + "]"; }
    }

    private ServerSocket home;
    private Thread homeThread;
    private final List<Seen> seen = Collections.synchronizedList(new ArrayList<>());
    private final List<CoreRuntime> cores = new ArrayList<>();
    private final List<MediaServiceCapability> caps = new ArrayList<>();
    private long now = 30_000;
    private boolean optedIn;

    /** A minimal home: records each request, answers {"ok":true}, closes the connection. */
    @Before public void startHome() throws Exception {
        home = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        homeThread = new Thread(() -> {
            while (!home.isClosed()) {
                try (Socket s = home.accept()) { answer(s); } catch (Exception closed) { /* stopped */ }
            }
        }, "test-home");
        homeThread.setDaemon(true);
        homeThread.start();
    }

    private void answer(Socket s) throws Exception {
        InputStream in = new BufferedInputStream(s.getInputStream());
        String request = line(in);
        String device = null;
        int length = 0;
        for (String h = line(in); !h.isEmpty(); h = line(in)) {
            int colon = h.indexOf(':');
            if (colon < 0) continue;
            String name = h.substring(0, colon).trim().toLowerCase(Locale.ROOT), value = h.substring(colon + 1).trim();
            if (name.equals("x-daylight-device")) device = value;
            if (name.equals("content-length")) length = Integer.parseInt(value);
        }
        byte[] body = new byte[length];
        for (int off = 0; off < length; ) { int n = in.read(body, off, length - off); if (n < 0) break; off += n; }
        String[] parts = request.split(" ");
        String path = parts.length > 1 ? parts[1].replaceFirst("\\?.*$", "") : "";
        seen.add(new Seen(parts[0], path, device, new String(body, StandardCharsets.UTF_8)));
        byte[] answer = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
        OutputStream out = s.getOutputStream();
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + answer.length
                + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        out.write(answer);
        out.flush();
    }

    private static String line(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c = in.read(); c >= 0 && c != '\n'; c = in.read()) if (c != '\r') b.write(c);
        return b.toString("US-ASCII");
    }

    @After public void tearDown() throws Exception {
        for (MediaServiceCapability c : caps) c.stop();
        TestCore.releaseMainThread();
        net.kckern.daylight.core.Emulator.forceForTests(null);
        home.close();
    }

    /** A capability with the real HTTP client (no api passed in), on an emulator or a device. */
    private MediaServiceCapability capability(boolean emulator) throws Exception {
        CoreRuntime core = TestCore.create(tmp.newFolder());
        // What core reads from android.os.Build on a real install (Backend.from, at register).
        net.kckern.daylight.core.Emulator.forceForTests(emulator);
        MediaServiceCapability cap = new MediaServiceCapability(null, () -> now, id -> { });
        cap.progressOptIn = () -> optedIn;
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "http://127.0.0.1:" + home.getLocalPort());
        cores.add(core);
        caps.add(cap);
        return cap;
    }

    private static String deviceId(MediaServiceCapability cap) {
        // fleet:<device id>, as the device's own header says.
        return cap.clientDevice.value().replaceFirst("^fleet:", "").replaceFirst("-emulator$", "");
    }

    private static void play(MediaServiceCapability cap, String id, long positionMs) throws Exception {
        cap.call(new JSONObject().put("op", "event").put("id", id).put("title", id)
                .put("positionMs", positionMs).put("durationMs", 3_600_000).put("state", "playing"));
    }

    /** Every household write the capability can make, as the phone's screens ask for them. */
    private static List<Integer> everyWrite(MediaServiceCapability cap) throws Exception {
        List<Integer> statuses = new ArrayList<>();
        play(cap, "plex:11", 30_000);
        statuses.add(cap.call(new JSONObject().put("op", "mark-finished").put("ids", new JSONArray().put("plex:11"))).status);
        statuses.add(cap.call(new JSONObject().put("op", "book-finished").put("contentId", "plex:12").put("finished", false)
                .put("restoreSeconds", 600).put("durationSeconds", 6000).put("title", "Part")).status);
        statuses.add(cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:13").put("hidden", true)).status);
        statuses.add(cap.call(new JSONObject().put("op", "continue-decide").put("contentId", "plex:14").put("decision", "clear")).status);
        statuses.add(cap.call(new JSONObject().put("op", "save-playlist").put("title", "Test")
                .put("items", new JSONArray().put(new JSONObject().put("id", "plex:15").put("title", "A")))).status);
        statuses.add(cap.call(new JSONObject().put("op", "screen-command").put("device", "office-tv")
                .put("command", "transport").put("params", new JSONObject().put("action", "pause"))).status);
        return statuses;
    }

    private List<Seen> writes() {
        List<Seen> w = new ArrayList<>();
        synchronized (seen) { for (Seen s : seen) if (s.write()) w.add(s); }
        return w;
    }

    // ── the rules ──

    @Test public void aDeviceAlwaysWritesAnEmulatorOnlyWhenOptedIn() {
        assertTrue(EmulatorProgress.posts(false, false));
        assertTrue(EmulatorProgress.posts(false, true));
        assertFalse(EmulatorProgress.posts(true, false));
        assertTrue(EmulatorProgress.posts(true, true));
    }

    @Test public void anEmulatorsSessionAndDeviceAreItsOwn() {
        assertEquals("phone-ab12cd34", EmulatorProgress.sessionId(false, "ab12cd34"));
        assertEquals("phone-emulator-ab12cd34", EmulatorProgress.sessionId(true, "ab12cd34"));
        assertEquals("the id its inbox polls as", "phone-emulator", InboxIdentity.inboxDeviceId("phone", true));
    }

    // ── an emulator not opted in ──

    @Test public void anEmulatorNotOptedInWritesNothingOfTheHouseholds() throws Exception {
        MediaServiceCapability cap = capability(true);
        List<Integer> statuses = everyWrite(cap);
        assertEquals("no POST, PUT or DELETE reached home", Collections.emptyList(), writes());
        assertFalse(cap.writesHousehold());
        assertEquals("continue-decide, save-playlist and screen-command are refused",
                Integer.valueOf(403), statuses.get(3));
        assertEquals(Integer.valueOf(403), statuses.get(4));
        assertEquals(Integer.valueOf(403), statuses.get(5));
    }

    @Test public void anEmulatorNotOptedInKeepsThePlaceHereAndQueuesNothing() throws Exception {
        MediaServiceCapability cap = capability(true);
        play(cap, "plex:11", 30_000);
        assertTrue("nothing queued to go out later", cap.pending().waiting().isEmpty());
        assertNotNull("the place is kept on this install", cap.positions().get("plex:11"));
    }

    @Test public void anEmulatorNotOptedInDropsWhatAnOlderBuildQueued() throws Exception {
        MediaServiceCapability cap = capability(true);
        cap.pending().keep(new JSONObject().put("assetId", "plex:5").put("seconds", 50).put("sessionId", "phone-0000aaaa"));
        cap.identitySink = e -> { };
        cap.start();
        Thread.sleep(300);
        assertEquals(Collections.emptyList(), writes());
        assertTrue("dropped, never sent under the phone's session id", cap.pending().waiting().isEmpty());
    }

    // ── an emulator opted in ──

    @Test public void anEmulatorOptedInWritesAndEveryRequestNamesTheEmulator() throws Exception {
        optedIn = true;
        MediaServiceCapability cap = capability(true);
        everyWrite(cap);
        String expected = "fleet:" + deviceId(cap) + "-emulator";
        assertTrue(cap.clientDevice.value().endsWith("-emulator"));
        assertFalse("its writes reached home", writes().isEmpty());
        boolean sawLog = false, sawWatched = false;
        synchronized (seen) {
            assertFalse(seen.isEmpty());
            for (Seen s : seen) {
                assertEquals("every request: " + s, expected, s.device);
                // A progress report carries the run's session; the undo of Mark finished carries none.
                String session = s.path.endsWith("/play/log") ? new JSONObject(s.body).optString("sessionId") : "";
                if (!session.isEmpty()) {
                    sawLog = true;
                    assertTrue(session, session.matches("phone-emulator-[0-9a-f]{8}"));
                }
                if (s.path.endsWith("/media/household/watched")) sawWatched = true;
            }
        }
        assertTrue(sawLog);
        assertTrue(sawWatched);
    }

    // ── the identity line at start ──

    private JSONObject startAndCatchIdentity(MediaServiceCapability cap) throws Exception {
        final List<JSONObject> said = new ArrayList<>();
        cap.identitySink = said::add;
        System.clearProperty(MediaServiceCapability.IDENTITY_SAID);
        cap.start();
        assertEquals("one line", 1, said.size());
        // Once per process: a second start (a payload reload) says nothing.
        cap.stop();
        cap.start();
        assertEquals("once per process", 1, said.size());
        System.clearProperty(MediaServiceCapability.IDENTITY_SAID);
        return said.get(0);
    }

    @Test public void aDeviceSaysWhoItIsOnceAtStart() throws Exception {
        MediaServiceCapability cap = capability(false);
        JSONObject e = startAndCatchIdentity(cap);
        assertEquals(MediaServiceCapability.IDENTITY_EVENT, e.getString("event"));
        assertEquals("info", e.getString("level"));
        assertEquals("phone", e.getJSONObject("context").getString("app"));
        JSONObject d = e.getJSONObject("data");
        assertEquals(cap.clientDevice.value(), d.getString("device"));
        assertFalse(d.getString("device").endsWith("-emulator"));
        assertFalse(d.getBoolean("emulator"));
        assertTrue(d.getBoolean("writesHousehold"));
    }

    @Test public void anEmulatorSaysWhoItIsAsAWarning() throws Exception {
        MediaServiceCapability cap = capability(true);
        JSONObject e = startAndCatchIdentity(cap);
        assertEquals("warn", e.getString("level"));
        JSONObject d = e.getJSONObject("data");
        assertTrue(d.getString("device").endsWith("-emulator"));
        assertTrue(d.getBoolean("emulator"));
        assertFalse(d.getBoolean("writesHousehold"));
    }

    @Test public void anOptedInEmulatorSaysItWrites() throws Exception {
        optedIn = true;
        JSONObject d = startAndCatchIdentity(capability(true)).getJSONObject("data");
        assertTrue(d.getBoolean("emulator"));
        assertTrue(d.getBoolean("writesHousehold"));
    }

    @Test public void theLineGoesToClientLogAsTheRelaySendsIt() throws Exception {
        MediaServiceCapability cap = capability(true);
        JSONObject e = net.kckern.daylight.core.backend.TelemetryRelay.event(MediaServiceCapability.IDENTITY_EVENT,
                "warn", "media-service", cap.identity(), 0);
        assertTrue(net.kckern.daylight.core.backend.TelemetryRelay.send(
                net.kckern.daylight.core.backend.Backend.from(cores.get(0)),
                new net.kckern.daylight.core.backend.BackendHttp(cap.clientDevice), new JSONArray().put(e)));
        Seen posted = null;
        synchronized (seen) { for (Seen s : seen) if (s.path.equals("/api/v1/client-log")) posted = s; }
        assertNotNull(posted);
        assertTrue(posted.device, posted.device.endsWith("-emulator"));
        JSONObject body = new JSONObject(posted.body);
        assertEquals("android", body.getString("source"));
        assertEquals(MediaServiceCapability.IDENTITY_EVENT, body.getJSONArray("events").getJSONObject(0).getString("event"));
    }

    // ── a device ──

    @Test public void aDeviceIsUnchanged() throws Exception {
        MediaServiceCapability cap = capability(false);
        everyWrite(cap);
        assertTrue(cap.writesHousehold());
        String device = cap.clientDevice.value();
        assertTrue(device, device.startsWith("fleet:") && !device.endsWith("-emulator"));
        boolean sawLog = false;
        synchronized (seen) {
            assertFalse(seen.isEmpty());
            for (Seen s : seen) {
                assertEquals("every request: " + s, device, s.device);
                // A progress report carries the run's session; the undo of Mark finished carries none.
                String session = s.path.endsWith("/play/log") ? new JSONObject(s.body).optString("sessionId") : "";
                if (!session.isEmpty()) {
                    sawLog = true;
                    assertTrue(session, session.matches("phone-[0-9a-f]{8}"));
                }
            }
        }
        assertTrue(sawLog);
        assertFalse(writes().isEmpty());
    }
}
