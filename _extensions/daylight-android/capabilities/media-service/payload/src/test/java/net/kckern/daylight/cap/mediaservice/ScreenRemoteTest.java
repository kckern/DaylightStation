package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.backend.Http;

import org.json.JSONObject;
import org.junit.Test;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public class ScreenRemoteTest {
    private final List<String> calls = new ArrayList<>();
    private int status = 200;
    private String body = "{\"ok\":true}";

    private final Http http = new Http() {
        @Override public Reply get(String url) { calls.add("GET " + url); return new Reply(status, body); }
        @Override public Reply postJson(String url, String json) { calls.add("POST " + url + " " + json); return new Reply(status, body); }
        @Override public Reply putJson(String url, String json) { calls.add("PUT " + url + " " + json); return new Reply(status, body); }
        @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) {
            throw new AssertionError("no uploads");
        }
    };

    private final ScreenRemote remote = new ScreenRemote(http, path -> "https://home.example" + path, () -> "Phone", () -> "cmd-1");

    /** The same rule as the web fleet: content control or fleet: true. Only id and name leave. */
    @Test public void screensAreTheDevicesWithContentControlOrAFleetFlag() throws Exception {
        body = "{\"devices\":{"
                + "\"office-tv\":{\"name\":\"Office Screen\",\"type\":\"linux-pc\",\"content_control\":{\"provider\":\"x\"},\"host\":\"10.0.0.5\"},"
                + "\"garage-tv\":{\"fleet\":true},"
                + "\"phone\":{},"
                + "\"printer\":{\"name\":\"Printer\",\"type\":\"laser-printer\"},"
                + "\"Bad Id\":{\"fleet\":true}}}";
        JSONObject reply = remote.screens();
        assertEquals("GET https://home.example/api/v1/device/config", calls.get(0));
        assertEquals(2, reply.getJSONArray("items").length());
        Map<String, String> names = new java.util.HashMap<>();
        Map<String, String> types = new java.util.HashMap<>();
        for (int i = 0; i < 2; i++) {
            JSONObject item = reply.getJSONArray("items").getJSONObject(i);
            assertEquals(3, item.length());
            names.put(item.getString("id"), item.getString("name"));
            types.put(item.getString("id"), item.getString("type"));
        }
        assertEquals("Office Screen", names.get("office-tv"));
        assertEquals("garage-tv", names.get("garage-tv"));
        assertEquals("linux-pc", types.get("office-tv"));
        assertEquals("", types.get("garage-tv"));
        assertFalse("hosts never leave the payload", reply.toString().contains("10.0.0.5"));
    }

    @Test public void aPlayingScreenAnswersItsSnapshot() throws Exception {
        body = "{\"state\":\"playing\",\"position\":12}";
        JSONObject reply = remote.session("office-tv");
        assertEquals("GET https://home.example/api/v1/device/office-tv/session", calls.get(0));
        assertEquals(200, reply.getInt("status"));
        assertEquals("playing", reply.getJSONObject("snapshot").getString("state"));
    }

    @Test public void thumbnailsBecomeBackendUrlsAndForeignOnesAreDropped() throws Exception {
        body = "{\"state\":\"playing\",\"currentItem\":{\"thumbnail\":\"/api/v1/display/share:s1\"},"
                + "\"queue\":{\"items\":[{\"thumbnail\":\"https://evil.example/x.png\"},{\"thumbnail\":\"//evil.example/y\"}]}}";
        JSONObject snap = remote.session("office-tv").getJSONObject("snapshot");
        assertEquals("https://home.example/api/v1/display/share:s1", snap.getJSONObject("currentItem").getString("thumbnail"));
        assertFalse(snap.getJSONObject("queue").getJSONArray("items").getJSONObject(0).has("thumbnail"));
        assertFalse(snap.getJSONObject("queue").getJSONArray("items").getJSONObject(1).has("thumbnail"));
    }

    /** Off: the last snapshot it sent comes back as the snapshot, with when it was seen. */
    @Test public void anOffScreenAnswersItsLastKnownSnapshot() throws Exception {
        status = 503;
        body = "{\"offline\":true,\"lastKnown\":{\"state\":\"paused\"},\"lastSeenAt\":\"2026-11-25T20:00:00Z\"}";
        JSONObject reply = remote.session("office-tv");
        assertEquals(503, reply.getInt("status"));
        assertEquals("paused", reply.getJSONObject("snapshot").getString("state"));
        assertEquals("2026-11-25T20:00:00Z", reply.getString("lastSeenAt"));
    }

    @Test public void idleAndNeverSeenAreStatusesNotFailures() throws Exception {
        status = 204; body = "";
        assertFalse(remote.session("office-tv").has("snapshot"));
        status = 404; body = "{\"code\":\"DEVICE_NOT_FOUND\"}";
        assertEquals(404, remote.session("office-tv").getInt("status"));
    }

    /** A backend failure, or a 503 that is not a screen being off, is not "off". */
    @Test public void aBackendFailureIsNotAScreenThatIsOff() throws Exception {
        status = 500; body = "boom";
        assertEquals(500, remote.session("office-tv").getInt("status"));
        status = 503; body = "{\"ok\":false,\"error\":\"sessions not configured\"}";
        JSONObject r = remote.session("office-tv");
        assertEquals(500, r.getInt("status"));
        assertFalse(r.has("snapshot"));
    }

    @Test(expected = MediaApi.Refused.class)
    public void anyOtherStatusIsARefusal() throws Exception {
        status = 418;
        remote.session("office-tv");
    }

    @Test public void aCommandSentButNotAnsweredSaysSoAndIsNotRetried() throws Exception {
        ScreenRemote slow = new ScreenRemote(new Http() {
            @Override public Reply get(String url) { throw new AssertionError(); }
            @Override public Reply postJson(String url, String json) throws java.io.IOException {
                calls.add("POST " + url);
                throw new java.net.SocketTimeoutException("read timed out");
            }
            @Override public Reply postFile(String url, String c, File f, Map<String, String> h) { throw new AssertionError(); }
        }, path -> "https://home.example" + path, () -> "Phone", () -> "cmd-9");
        JSONObject r = slow.command(new JSONObject().put("device", "office-tv").put("command", "transport").put("action", "pause"));
        assertTrue(r.getBoolean("ok"));
        assertFalse(r.getBoolean("accepted"));
        assertEquals("no_answer", r.getString("code"));
        assertEquals(1, calls.size());
    }

    @Test(expected = IllegalArgumentException.class)
    public void aDeviceIdIsNeverAPath() throws Exception {
        remote.session("../config");
    }

    @Test public void aSeekIsATransportCommandWithItsIdAndThisDevicesName() throws Exception {
        JSONObject reply = remote.command(new JSONObject().put("device", "office-tv").put("command", "transport")
                .put("action", "seekAbs").put("value", 42.5));
        String call = calls.get(0);
        assertTrue(call, call.startsWith("POST https://home.example/api/v1/device/office-tv/session/transport "));
        JSONObject sent = new JSONObject(call.substring(call.indexOf('{')));
        assertEquals("cmd-1", sent.getString("commandId"));
        assertEquals("seekAbs", sent.getString("action"));
        assertEquals(42.5, sent.getDouble("value"), 0);
        assertEquals("Phone", sent.getJSONObject("origin").getString("name"));
        assertTrue(reply.getBoolean("accepted"));
        assertEquals("cmd-1", reply.getString("commandId"));
    }

    @Test public void pauseSendsNoValue() throws Exception {
        remote.command(new JSONObject().put("device", "office-tv").put("command", "transport").put("action", "pause"));
        assertFalse(calls.get(0).contains("\"value\""));
    }

    @Test public void queueJumpAndRemoveNameTheEntryNotTheContent() throws Exception {
        remote.command(new JSONObject().put("device", "office-tv").put("command", "queue").put("queueOp", "jump").put("queueItemId", "q7"));
        assertTrue(calls.get(0), calls.get(0).startsWith("POST https://home.example/api/v1/device/office-tv/session/queue/jump "));
        assertTrue(calls.get(0).contains("\"queueItemId\":\"q7\""));
        remote.command(new JSONObject().put("device", "office-tv").put("command", "queue").put("queueOp", "clear"));
        assertTrue(calls.get(1).startsWith("POST https://home.example/api/v1/device/office-tv/session/queue/clear "));
    }

    @Test public void aDpadPressPostsToTheScreensInputRoute() throws Exception {
        remote.command(new JSONObject().put("device", "livingroom-tv").put("command", "input").put("action", "navigate").put("direction", "left"));
        remote.command(new JSONObject().put("device", "livingroom-tv").put("command", "input").put("action", "select").put("direction", "up"));
        assertTrue(calls.get(0), calls.get(0).startsWith("POST https://home.example/api/v1/device/livingroom-tv/input "));
        JSONObject first = new JSONObject(calls.get(0).substring(calls.get(0).indexOf('{')));
        assertEquals("navigate", first.getString("action"));
        assertEquals("left", first.getString("direction"));
        assertEquals("Phone", first.getJSONObject("origin").getString("name"));
        assertFalse("only navigate carries a direction", calls.get(1).contains("direction"));
        String[][] bad = { {"action", "navigate"}, {"action", "type"} };
        for (String[] b : bad) {
            try { remote.command(new JSONObject().put("device", "tv").put("command", "input").put(b[0], b[1])); fail(b[1]); }
            catch (IllegalArgumentException expected) { }
        }
        assertEquals(2, calls.size());
    }

    @Test public void aReorderSendsTheNewOrderById() throws Exception {
        remote.command(new JSONObject().put("device", "office-tv").put("command", "queue").put("queueOp", "reorder")
                .put("items", new org.json.JSONArray().put("q2").put("q1")));
        assertTrue(calls.get(0), calls.get(0).startsWith("POST https://home.example/api/v1/device/office-tv/session/queue/reorder "));
        assertTrue(calls.get(0).contains("\"items\":[\"q2\",\"q1\"]"));
    }

    @Test public void shuffleRepeatAndVolumeArePuts() throws Exception {
        remote.command(new JSONObject().put("device", "office-tv").put("command", "shuffle").put("enabled", true));
        remote.command(new JSONObject().put("device", "office-tv").put("command", "repeat").put("mode", "all"));
        remote.command(new JSONObject().put("device", "office-tv").put("command", "volume").put("level", 30));
        assertTrue(calls.get(0).startsWith("PUT https://home.example/api/v1/device/office-tv/session/shuffle "));
        assertTrue(calls.get(0).contains("\"enabled\":true"));
        assertTrue(calls.get(1).contains("/session/repeat ") && calls.get(1).contains("\"mode\":\"all\""));
        assertTrue(calls.get(2).contains("/session/volume ") && calls.get(2).contains("\"level\":30"));
    }

    /** The screen did not confirm: handed back with the backend's code, and not sent again. */
    @Test public void anUnconfirmedCommandIsReportedOnce() throws Exception {
        status = 502;
        body = "{\"ok\":false,\"error\":\"no ack\",\"code\":\"DEVICE_REFUSED\"}";
        JSONObject reply = remote.command(new JSONObject().put("device", "office-tv").put("command", "transport").put("action", "play"));
        assertFalse(reply.getBoolean("accepted"));
        assertEquals(502, reply.getInt("status"));
        assertEquals("DEVICE_REFUSED", reply.getString("code"));
        assertEquals(1, calls.size());
    }

    @Test public void unknownKindsActionsAndOpsAreRefusedBeforeSending() throws Exception {
        String[][] bad = {
                {"command", "system"}, {"command", "transport", "action", "goLive"},
                {"command", "queue", "queueOp", "play-now"}, {"command", "repeat", "mode", "sometimes"},
        };
        for (String[] b : bad) {
            JSONObject r = new JSONObject().put("device", "office-tv");
            for (int i = 0; i < b.length; i += 2) r.put(b[i], b[i + 1]);
            try { remote.command(r); fail(r.toString()); } catch (IllegalArgumentException expected) { }
        }
        try { remote.command(new JSONObject().put("device", "office-tv").put("command", "volume").put("level", 101)); fail(); }
        catch (IllegalArgumentException expected) { }
        assertTrue(calls.isEmpty());
    }

    /** A browser open as a screen (/screen/adhoc) is listed while it reports in; a stale or odd one is not. */
    @Test public void liveBrowserScreensJoinTheList() throws Exception {
        long now = java.time.OffsetDateTime.parse("2026-11-26T09:00:00Z").toInstant().toEpochMilli();
        List<String> seen = new ArrayList<>();
        Http byUrl = new Http() {
            @Override public Reply get(String url) {
                seen.add(url);
                if (url.endsWith("/api/v1/device/config")) return new Reply(200, "{\"devices\":{\"office-tv\":{\"fleet\":true}}}");
                return new Reply(200, "{\"screens\":["
                        + "{\"id\":\"browser:abcd1234ef\",\"name\":\"MacBook\",\"type\":\"browser\",\"lastSeen\":\"2026-11-26T08:59:10Z\"},"
                        + "{\"id\":\"browser:stale0001\",\"name\":\"Old tab\",\"lastSeen\":\"2026-11-26T08:40:00Z\"},"
                        + "{\"id\":\"browser:online01\",\"name\":\"\",\"online\":true},"
                        + "{\"id\":\"browser:x\",\"name\":\"Bad\",\"online\":true},"
                        + "{\"id\":\"office-tv\",\"name\":\"Office\",\"online\":true}]}");
            }
            @Override public Reply postJson(String url, String json) { seen.add("POST " + url); return new Reply(200, "{\"ok\":true}"); }
            @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) { throw new AssertionError(); }
        };
        ScreenRemote r = new ScreenRemote(byUrl, path -> "https://home.example" + path, () -> "Phone", () -> "cmd-1", () -> now);
        org.json.JSONArray items = r.screens().getJSONArray("items");
        assertEquals(3, items.length());
        assertEquals("office-tv", items.getJSONObject(0).getString("id"));
        assertEquals("browser:abcd1234ef", items.getJSONObject(1).getString("id"));
        assertEquals("MacBook", items.getJSONObject(1).getString("name"));
        assertEquals("browser", items.getJSONObject(1).getString("type"));
        assertEquals("Browser", items.getJSONObject(2).getString("name"));

        // Its session and its D-pad go to the device routes with the colon encoded.
        r.session("browser:abcd1234ef");
        assertTrue(seen.contains("https://home.example/api/v1/device/browser%3Aabcd1234ef/session"));
        r.command(new JSONObject().put("device", "browser:abcd1234ef").put("command", "input").put("action", "select"));
        assertTrue(seen.toString(), seen.contains("POST https://home.example/api/v1/device/browser%3Aabcd1234ef/input"));
    }

    @Test public void theScreenListStillAnswersWhenTheBrowserListCannot() throws Exception {
        Http half = new Http() {
            @Override public Reply get(String url) {
                if (url.endsWith("/api/v1/device/config")) return new Reply(200, "{\"devices\":{\"office-tv\":{\"fleet\":true}}}");
                return new Reply(500, "nope");
            }
            @Override public Reply postJson(String url, String json) { return new Reply(200, "{}"); }
            @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) { throw new AssertionError(); }
        };
        assertEquals(1, new ScreenRemote(half, path -> "https://home.example" + path, () -> "Phone").screens().getJSONArray("items").length());
    }

    /** An idle screen can be started from the phone: the web's load route, play or queue. */
    @Test public void loadStartsAListOrAnItemOnAScreen() throws Exception {
        JSONObject reply = remote.command(new JSONObject().put("device", "office-tv").put("command", "load")
                .put("queue", "plex:440630").put("shuffle", true));
        assertEquals("GET https://home.example/api/v1/device/office-tv/load?queue=plex%3A440630&dispatchId=cmd-1&deferredRetry=0&shuffle=1",
                calls.get(0));
        assertTrue(reply.getBoolean("accepted"));
        remote.command(new JSONObject().put("device", "office-tv").put("command", "load").put("play", "plex:1"));
        assertEquals("GET https://home.example/api/v1/device/office-tv/load?play=plex%3A1&dispatchId=cmd-1&deferredRetry=0", calls.get(1));
    }

    @Test public void aRefusedLoadSaysWhichStepFailed() throws Exception {
        status = 503; body = "{\"ok\":false,\"failedStep\":\"input\",\"error\":\"no keyboard\"}";
        JSONObject reply = remote.command(new JSONObject().put("device", "office-tv").put("command", "load").put("play", "plex:1"));
        assertFalse(reply.getBoolean("accepted"));
        assertEquals("input", reply.getString("code"));
    }

    @Test public void loadTakesOneContentIdOfTheRightShape() {
        for (JSONObject bad : new JSONObject[] {
                new JSONObject(java.util.Map.of("device", "office-tv", "command", "load")),
                new JSONObject(java.util.Map.of("device", "office-tv", "command", "load", "play", "plex:1", "queue", "plex:2")),
                new JSONObject(java.util.Map.of("device", "office-tv", "command", "load", "play", "plex:1&op=x")) }) {
            try { remote.command(bad); fail("accepted " + bad); } catch (Exception expected) { assertTrue(expected instanceof IllegalArgumentException); }
        }
        assertTrue(calls.isEmpty());
    }

    /** The phone is a Play-on target for the web, never for itself. */
    @Test public void theListLeavesOutThisDevice() throws Exception {
        JSONObject reply = new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "phone")).put(new JSONObject().put("id", "office-tv")));
        org.json.JSONArray left = ScreenRemote.without(reply, "phone", "phone").getJSONArray("items");
        assertEquals(1, left.length());
        assertEquals("office-tv", left.getJSONObject(0).getString("id"));
    }

    @Test public void aSpeedChangeIsATransportRateCommandToTheDeviceSession() throws Exception {
        JSONObject reply = remote.command(new JSONObject().put("device", "office-tv").put("command", "transport")
                .put("action", "rate").put("value", 1.5));
        String call = calls.get(0);
        assertTrue(call, call.startsWith("POST https://home.example/api/v1/device/office-tv/session/transport "));
        JSONObject sent = new JSONObject(call.substring(call.indexOf('{')));
        assertEquals("rate", sent.getString("action"));
        assertEquals(1.5, sent.getDouble("value"), 0);
        assertEquals("cmd-1", sent.getString("commandId"));
        assertTrue(reply.getBoolean("accepted"));
    }

    @Test public void aSpeedOutsideTheScreensRangeOrStepIsRefusedBeforeAnyCall() throws Exception {
        for (double bad : new double[] { 0.25, 2.5, 1.33, Double.NaN }) {
            try {
                remote.command(new JSONObject().put("device", "office-tv").put("command", "transport").put("action", "rate").put("value", bad));
                fail("rate " + bad);
            } catch (IllegalArgumentException | org.json.JSONException expected) { /* refused */ }
        }
        assertTrue(calls.isEmpty());
    }

    @Test public void everyTransportTheRemoteSendsStillGoesOut() throws Exception {
        for (String[] a : new String[][] { { "play", null }, { "pause", null }, { "skipNext", null }, { "skipPrev", null },
                { "seekRel", "10" }, { "seekAbs", "5" } }) {
            JSONObject req = new JSONObject().put("device", "office-tv").put("command", "transport").put("action", a[0]);
            if (a[1] != null) req.put("value", Double.parseDouble(a[1]));
            remote.command(req);
        }
        assertEquals(6, calls.size());
    }

    /** A speaker's refusal says why in a sentence: the reply carries the backend's message and error. */
    @Test public void aRefusedCommandCarriesTheBackendsWords() throws Exception {
        status = 422;
        body = "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"error\":\"Speakers cannot shuffle yet.\",\"message\":\"Shuffle is not available on a speaker.\"}";
        JSONObject reply = remote.command(new JSONObject().put("device", "speaker-grey").put("command", "shuffle").put("enabled", true));
        assertFalse(reply.getBoolean("accepted"));
        assertEquals(422, reply.getInt("status"));
        assertEquals("UNSUPPORTED", reply.getString("code"));
        assertEquals("Speakers cannot shuffle yet.", reply.getString("error"));
        assertEquals("Shuffle is not available on a speaker.", reply.getString("message"));
    }

    /** A speaker's refused load names its refusal and the sentence that explains it. */
    @Test public void aRefusedSpeakerLoadCarriesItsRefusalAndSentence() throws Exception {
        status = 200;
        body = "{\"ok\":false,\"failedStep\":\"load\",\"refusal\":\"HUB_BUSY\",\"error\":\"The speaker hub is busy with another speaker.\"}";
        JSONObject reply = remote.command(new JSONObject().put("device", "speaker-grey").put("command", "load").put("queue", "plex:440630"));
        assertFalse(reply.getBoolean("accepted"));
        assertEquals("load", reply.getString("code"));
        assertEquals("HUB_BUSY", reply.getString("refusal"));
        assertEquals("The speaker hub is busy with another speaker.", reply.getString("error"));
    }

    /** Only strings are carried: a body's other shapes never reach the reply. */
    @Test public void nonStringWordsAreNotCarried() throws Exception {
        status = 422;
        body = "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":{\"x\":1},\"refusal\":3}";
        JSONObject reply = remote.command(new JSONObject().put("device", "speaker-grey").put("command", "transport").put("action", "play"));
        assertFalse(reply.has("message"));
        assertFalse(reply.has("refusal"));
    }

    /** Every backend string carried on a reply is capped at 200 characters. */
    @Test public void backendWordsAreCapped() throws Exception {
        status = 422;
        String longWords = "x ".repeat(300);
        body = new JSONObject().put("ok", false).put("code", "UNSUPPORTED").put("error", longWords)
                .put("message", longWords).put("refusal", longWords).toString();
        JSONObject reply = remote.command(new JSONObject().put("device", "speaker-grey").put("command", "transport").put("action", "play"));
        assertEquals(200, reply.getString("error").length());
        assertEquals(200, reply.getString("message").length());
        assertEquals(200, reply.getString("refusal").length());
        JSONObject load = remote.command(new JSONObject().put("device", "speaker-grey").put("command", "load").put("queue", "plex:1"));
        assertEquals(200, load.getString("error").length());
        assertEquals(200, load.getString("refusal").length());
    }
}
