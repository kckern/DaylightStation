package net.kckern.daylight.cap.quickinput;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.Http;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public class ShareClientTest {
    private static final String ID = "1700000000000-ab12cd34";
    private static final String VIDEO = "Look https://youtu.be/abc123 great";

    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private Backend backend;
    private ShareClient client;
    private long now = 1_700_000_100_000L;

    private int status = 200;
    private String body;
    private IOException failure;
    private RuntimeException crash;
    private long delayMs;
    private final List<String> gets = new ArrayList<>();
    private final List<Map<String, String>> getHeaders = new ArrayList<>();
    private String postedUrl, postedType, postedText;
    private Map<String, String> postedHeaders;
    private int posts;

    private final Http http = new Http() {
        @Override public Reply get(String url, Map<String, String> headers) throws IOException {
            getHeaders.add(headers);
            return get(url);
        }
        @Override public Reply get(String url) throws IOException {
            gets.add(url);
            pause();
            if (crash != null) throw crash;
            if (failure != null) throw failure;
            return new Reply(status, body);
        }
        @Override public Reply postJson(String url, String json) { throw new AssertionError(); }
        @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) throws IOException {
            posts++;
            pause();
            if (crash != null) throw crash;
            if (failure != null) throw failure;
            postedUrl = url; postedType = contentType; postedHeaders = headers;
            postedText = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
            return new Reply(status, body);
        }
        private void pause() { if (delayMs > 0) try { Thread.sleep(delayMs); } catch (InterruptedException e) { throw new RuntimeException(e); } }
    };

    @Before public void setUp() throws Exception {
        CoreRuntime core = TestCore.create(tmp.newFolder());
        backend = Backend.from(core);
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
        core.settings().set(Backend.USER, "example-user");
        client = new ShareClient(backend, http, () -> now, tmp.newFolder(), 300, 300);
    }

    private static Destinations.Destination dest(String id, String route) {
        return new Destinations.Destination(id, id, Destinations.Kind.TEXT, route);
    }
    private static final Destinations.Destination SCREEN = dest("share-screen-a", "/api/v1/share/to/screen-a/text");
    private static final Destinations.Destination PHONE = dest("phone", "/api/v1/share/to/phone/text");

    private static String receipt(boolean duplicate, String share) {
        return "{\"ok\":true,\"inputId\":\"" + ID + "\",\"duplicate\":" + duplicate + (share == null ? "" : ",\"share\":" + share) + "}";
    }
    private static final String SHARE = "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\"}";

    // ── the URL ───────────────────────────────────────────────────────────────

    @Test public void theFirstWebLinkInTheTextIsTheOne() {
        assertEquals("https://youtu.be/abc123", ShareClient.firstUrl(VIDEO));
        assertEquals("https://example.com/a?b=1", ShareClient.firstUrl("(https://example.com/a?b=1), and http://x.example"));
        assertNull(ShareClient.firstUrl("no link here"));
        assertNull(ShareClient.firstUrl("ftp://example.com/a"));
        assertNull(ShareClient.firstUrl(null));
    }

    // ── preview ───────────────────────────────────────────────────────────────

    @Test public void aPreviewIsTheServersAnswerWithoutWhatTheSheetDoesNotUse() throws Exception {
        body = "{\"kind\":\"video\",\"provider\":\"youtube\",\"title\":\"A talk\",\"channel\":\"A channel\",\"thumbnail\":\"https://img.example/t.jpg\",\"durationSec\":754,\"internal\":1}";
        JSONObject a = client.preview(VIDEO);
        assertTrue(a.getBoolean("ok"));
        JSONObject p = a.getJSONObject("preview");
        assertEquals("A talk", p.getString("title"));
        assertEquals("A channel", p.getString("channel"));
        assertEquals("https://img.example/t.jpg", p.getString("thumbnail"));
        assertEquals(754, p.getInt("durationSec"));
        assertEquals("youtube", p.getString("provider"));
        assertFalse(p.has("internal"));
        assertEquals("https://kiosk.example/api/v1/share/preview?url=https%3A%2F%2Fyoutu.be%2Fabc123", gets.get(0));
    }

    @Test public void aPreviewIsOnlyAskedForAnHttpLink() throws Exception {
        body = "{\"title\":\"A talk\"}";
        for (String text : new String[] { "no link at all", "ftp://example.com/a", "javascript:alert(1)", "intent://x#Intent;end", "file:///etc/passwd", "" }) {
            assertTrue(text, client.preview(text).isNull("preview"));
        }
        assertFalse(client.preview(VIDEO).isNull("preview"));
    }

    @Test public void aPreviewWithOnlyAThumbnailKeepsIt() throws Exception {
        body = "{\"kind\":\"video\",\"provider\":\"youtube\",\"title\":null,\"channel\":null,\"thumbnail\":\"https://img.example/t.jpg\",\"durationSec\":null}";
        JSONObject p = client.preview(VIDEO).getJSONObject("preview");
        assertFalse(p.has("title"));
        assertEquals("https://img.example/t.jpg", p.getString("thumbnail"));
    }

    @Test public void noPreviewForAnOlderServerAnUnhandledLinkOrAnythingElse() throws Exception {
        for (int s : new int[] { 404, 400, 500, 502 }) {
            status = s;
            body = "{\"error\":\"no_handler\"}";
            JSONObject a = client.preview(VIDEO);
            assertTrue("status " + s, a.getBoolean("ok"));
            assertTrue(a.isNull("preview"));
        }
        status = 200;
        for (String junk : new String[] { "<html>sign in</html>", "", "[]", "{\"title\":5}" }) {
            body = junk;
            assertTrue(junk, client.preview(VIDEO).isNull("preview"));
        }
    }

    @Test public void noLinkIsNoRequest() throws Exception {
        body = "{\"title\":\"x\"}";
        assertTrue("text the server calls castable or says nothing of is no preview", client.preview("just words").isNull("preview"));
        assertTrue(client.preview("   ").isNull("preview"));
    }

    @Test public void aPreviewThatFailsOrCrashesIsNoPreviewAndNeverThrows() throws Exception {
        failure = new IOException("no route");
        assertTrue(client.preview(VIDEO).isNull("preview"));
        failure = null;
        crash = new IllegalStateException("boom");
        assertTrue(client.preview(VIDEO).isNull("preview"));
    }

    @Test public void aPreviewThatIsSlowIsNoPreviewWithinItsBudget() throws Exception {
        body = "{\"title\":\"A talk\"}";
        delayMs = 3000;
        long t0 = System.nanoTime();
        assertTrue(client.preview(VIDEO).isNull("preview"));
        assertTrue("answered at the budget, not when the request ended", (System.nanoTime() - t0) / 1_000_000 < 1500);
    }

    @Test public void withTheSiteNotSetThereIsNoPreview() throws Exception {
        CoreRuntime other = TestCore.create(tmp.newFolder());
        ShareClient unset = new ShareClient(Backend.from(other), http, () -> now, tmp.newFolder(), 300, 300);
        assertTrue(unset.preview(VIDEO).isNull("preview"));
        assertTrue(gets.isEmpty());
    }

    // ── send ──────────────────────────────────────────────────────────────────

    @Test public void anAcceptedShareIsSentWithItsJobAndTheIdentityOfAnyUpload() throws Exception {
        body = receipt(false, SHARE);
        JSONObject a = client.send(SCREEN, VIDEO, ID);
        assertTrue(a.toString(), a.getBoolean("ok"));
        assertEquals("sent", a.getString("state"));
        assertFalse(a.getBoolean("duplicate"));
        JSONObject share = a.getJSONObject("share");
        assertEquals("video", share.getString("kind"));
        assertEquals("youtube", share.getString("provider"));
        assertEquals("s0123456789ab", share.getString("jobId"));
        assertEquals("screen-a", share.getString("target"));
        assertEquals("https://kiosk.example/api/v1/share/to/screen-a/text?user=example-user", postedUrl);
        assertEquals("text/plain; charset=utf-8", postedType);
        assertEquals(VIDEO, postedText);
        assertEquals(ID, postedHeaders.get("X-Daylight-Input-Id"));
        assertEquals(String.valueOf(now), postedHeaders.get("X-Daylight-Recorded-At"));
    }

    @Test public void aDuplicateAnswersTheSameShare() throws Exception {
        body = receipt(true, SHARE);
        JSONObject a = client.send(SCREEN, VIDEO, ID);
        assertEquals("sent", a.getString("state"));
        assertTrue(a.getBoolean("duplicate"));
        assertEquals("s0123456789ab", a.getJSONObject("share").getString("jobId"));
    }

    @Test public void anOlderLedgerRecordAnswersWithNoShare() throws Exception {
        body = receipt(true, null);
        JSONObject a = client.send(SCREEN, VIDEO, ID);
        assertEquals("sent", a.getString("state"));
        assertTrue(a.isNull("share"));
    }

    @Test public void aPlaylistShareKeepsItsPlaylistIdSoNowPlayingCanFollowIt() throws Exception {
        // A playlist answers with no single job: its playlist id is what the shell hands Now playing.
        body = receipt(false, "{\"kind\":\"playlist\",\"provider\":\"youtube\",\"target\":\"screen-a\",\"playlistId\":\"pl-0a1b2c3d\",\"contentId\":\"share:pl-0a1b2c3d\",\"count\":3}");
        JSONObject share = client.send(SCREEN, VIDEO, ID).getJSONObject("share");
        assertEquals("playlist", share.getString("kind"));
        assertEquals("pl-0a1b2c3d", share.getString("playlistId"));
        assertEquals("screen-a", share.getString("target"));
        assertFalse(share.has("jobId"));
    }

    @Test public void theSharesOwnContentIdIsPassedOnAndALegacyOneIsNot() throws Exception {
        body = receipt(false, "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\",\"canonicalContentId\":\"youtube:qr0f6t2UbOo\"}");
        assertEquals("youtube:qr0f6t2UbOo", client.send(SCREEN, VIDEO, ID).getJSONObject("share").getString("canonicalContentId"));
        body = receipt(false, "{\"kind\":\"playlist\",\"provider\":\"youtube\",\"target\":\"screen-a\",\"playlistId\":\"pl-0a1b2c3d\",\"canonicalContentId\":\"youtube:list/PLabc_-1\"}");
        assertEquals("youtube:list/PLabc_-1", client.send(SCREEN, VIDEO, ID).getJSONObject("share").getString("canonicalContentId"));
        body = receipt(false, "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\",\"canonicalContentId\":\"share:s0123456789ab\"}");
        assertFalse(client.send(SCREEN, VIDEO, ID).getJSONObject("share").has("canonicalContentId"));
        body = receipt(false, "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\",\"canonicalContentId\":\"<script>\"}");
        assertFalse(client.send(SCREEN, VIDEO, ID).getJSONObject("share").has("canonicalContentId"));
    }

    @Test public void aPlaylistIdThatIsNotOursIsDropped() throws Exception {
        body = receipt(false, "{\"kind\":\"playlist\",\"provider\":\"youtube\",\"target\":\"screen-a\",\"playlistId\":\"../x\"}");
        assertTrue(client.send(SCREEN, VIDEO, ID).isNull("share"));
    }

    @Test public void aShareSummaryThatIsNotOursIsDropped() throws Exception {
        body = receipt(false, "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"../x\",\"target\":\"screen-a\"}");
        assertTrue(client.send(SCREEN, VIDEO, ID).isNull("share"));
    }

    @Test public void thePhoneSendsToItsOwnRouteAndIsFetchOnly() throws Exception {
        body = receipt(false, "{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"phone\"}");
        JSONObject a = client.send(PHONE, VIDEO, ID);
        assertEquals("sent", a.getString("state"));
        assertEquals("phone", a.getJSONObject("share").getString("target"));
        assertEquals("https://kiosk.example/api/v1/share/to/phone/text?user=example-user", postedUrl);
    }

    @Test public void aStaleOrUnusableShareIsRefusedAndNeverQueued() throws Exception {
        status = 422;
        body = "{\"ok\":false,\"error\":\"unusable_input\",\"inputId\":\"" + ID + "\"}";
        JSONObject a = client.send(SCREEN, VIDEO, ID);
        assertFalse(a.getBoolean("ok"));
        assertEquals("refused", a.getString("state"));
        assertEquals("a link, so not a video the server can take", "no_video", a.getString("reason"));
        assertEquals("unusable", client.send(SCREEN, "no link at all", ID).getString("reason"));
    }

    @Test public void aShareOlderThanTenMinutesIsStaleWhateverTheServerSays() throws Exception {
        status = 422;
        body = "{\"ok\":false,\"error\":\"unusable_input\"}";
        ShareClient later = new ShareClient(backend, http, () -> now, tmp.newFolder(), 300, 300);
        String old = (now - 11 * 60_000L) + "-ab12cd34";
        assertEquals("stale", later.send(SCREEN, VIDEO, old).getString("reason"));
        assertEquals("the id's own time, not the clock", "no_video", later.send(SCREEN, VIDEO, (now - 60_000L) + "-ab12cd34").getString("reason"));
    }

    @Test public void theServersOwnReasonWins() throws Exception {
        status = 422;
        body = "{\"ok\":false,\"error\":\"unusable_input\",\"reason\":\"stale\"}";
        assertEquals("stale", client.send(SCREEN, VIDEO, ID).getString("reason"));
    }

    @Test public void anOlderServerWithNoPhoneRouteIsAPlainFailureAndNotQueued() throws Exception {
        status = 404;
        body = "<!DOCTYPE html><pre>Cannot POST /api/v1/share/to/phone/text</pre>";
        JSONObject a = client.send(PHONE, VIDEO, ID);
        assertFalse(a.getBoolean("ok"));
        assertEquals("failed", a.getString("state"));
        assertEquals("phone_unsupported", a.getString("reason"));
    }

    @Test public void aNotFoundThatIsTheIntakesOwnIsRetriedLater() throws Exception {
        status = 404;
        body = "{\"ok\":false,\"error\":\"unknown_user\"}";
        assertEquals("a screen's 404 is retried later", "queued", client.send(SCREEN, VIDEO, ID).getString("state"));
    }

    @Test public void everyOtherTroubleQueuesTheShareAndNeverThrows() throws Exception {
        for (int s : new int[] { 400, 403, 413, 429, 500, 502, 503 }) {
            status = s;
            body = "{\"ok\":false,\"error\":\"processing_failed\"}";
            JSONObject a = client.send(SCREEN, VIDEO, ID);
            assertTrue("status " + s, a.getBoolean("ok"));
            assertEquals("status " + s, "queued", a.getString("state"));
        }
        status = 200;
        for (String junk : new String[] { "<html>sign in</html>", "", "{\"ok\":true}", receipt(false, null).replace(ID, "another-id"),
                receipt(false, null) + "x" }) {
            body = junk;
            assertEquals(junk, "queued", client.send(SCREEN, VIDEO, ID).getString("state"));
        }
        for (IOException e : new IOException[] { new IOException("no route"), new SocketTimeoutException("slow"),
                new Http.NotSentException(new IOException("down")) }) {
            failure = e;
            assertEquals(e.toString(), "queued", client.send(SCREEN, VIDEO, ID).getString("state"));
        }
        failure = null;
        crash = new IllegalStateException("boom");
        assertEquals("queued", client.send(SCREEN, VIDEO, ID).getString("state"));
    }

    /** A hung send may already be playing: it is saved but not claimed as queued ("Saved · checking it went through"). */
    @Test public void aSendThatHangsIsUnclearAtItsBudgetAndNeverFailsForGood() throws Exception {
        body = receipt(false, SHARE);
        delayMs = 3000;
        long t0 = System.nanoTime();
        JSONObject a = client.send(SCREEN, VIDEO, ID);
        assertEquals("unclear", a.getString("state"));
        assertTrue(a.getBoolean("ok"));
        assertTrue((System.nanoTime() - t0) / 1_000_000 < 1500);
    }

    /** This phone cannot be queued for later: when the server sends it, no Now playing is there to play it and the job is orphaned. */
    @Test public void thePhoneIsNeverQueuedItNeedsAConnection() throws Exception {
        for (int s : new int[] { 400, 403, 500, 502, 503 }) {
            status = s;
            body = "{\"ok\":false,\"error\":\"processing_failed\"}";
            assertNeedsConnection(client.send(PHONE, VIDEO, ID));
        }
        status = 404;
        body = "{\"ok\":false,\"error\":\"unknown_user\"}";
        assertNeedsConnection(client.send(PHONE, VIDEO, ID));
        status = 200;
        body = "<html>sign in</html>";
        assertNeedsConnection(client.send(PHONE, VIDEO, ID));
        for (IOException e : new IOException[] { new IOException("no route"), new SocketTimeoutException("slow"), new Http.NotSentException(new IOException("down")) }) {
            failure = e;
            assertNeedsConnection(client.send(PHONE, VIDEO, ID));
        }
        failure = null;
        body = receipt(false, SHARE);
        delayMs = 3000;
        assertNeedsConnection(client.send(PHONE, VIDEO, ID));
    }

    private static void assertNeedsConnection(JSONObject a) throws Exception {
        assertFalse(a.getBoolean("ok"));
        assertEquals("failed", a.getString("state"));
        assertEquals("needs_connection", a.getString("reason"));
    }

    @Test public void aPhoneSendWithNoSiteSetNeedsAConnectionToo() throws Exception {
        CoreRuntime other = TestCore.create(tmp.newFolder());
        Backend noUser = Backend.from(other);
        other.settings().set(Backend.BASE_URL, "https://kiosk.example");
        ShareClient unset = new ShareClient(noUser, http, () -> now, tmp.newFolder(), 300, 300);
        assertNeedsConnection(unset.send(PHONE, VIDEO, ID));
        assertEquals(0, posts);
    }

    /** The thumbnail is read by an image loader: only https. */
    @Test public void aPreviewThumbnailOnPlainHttpIsDropped() throws Exception {
        body = "{\"kind\":\"video\",\"title\":\"A talk\",\"thumbnail\":\"http://img.example/t.jpg\"}";
        JSONObject p = client.preview(VIDEO).getJSONObject("preview");
        assertFalse(p.has("thumbnail"));
        assertEquals("A talk", p.getString("title"));
    }

    @Test public void anInstallThatCannotSendQueuesAndSendsNothing() throws Exception {
        CoreRuntime other = TestCore.create(tmp.newFolder());
        Backend noUser = Backend.from(other);
        other.settings().set(Backend.BASE_URL, "https://kiosk.example");
        ShareClient unset = new ShareClient(noUser, http, () -> now, tmp.newFolder(), 300, 300);
        assertEquals("queued", unset.send(SCREEN, VIDEO, ID).getString("state"));
        assertEquals(0, posts);
    }

    @Test public void aBadIdOrEmptyTextIsNotSent() throws Exception {
        assertEquals("bad_request", client.send(SCREEN, VIDEO, "../x").getString("error"));
        assertEquals("bad_request", client.send(SCREEN, "  ", ID).getString("error"));
        assertEquals(0, posts);
    }

    @Test public void theTemporaryFileIsGone() throws Exception {
        File dir = tmp.newFolder();
        ShareClient own = new ShareClient(backend, http, () -> now, dir, 300, 300);
        body = receipt(false, SHARE);
        own.send(SCREEN, VIDEO, ID);
        failure = new IOException("x");
        own.send(SCREEN, VIDEO, ID);
        String[] left = dir.list();
        assertEquals(0, left == null ? 0 : left.length);
    }

    @Test public void aNonCastableTextNamesTheJournalAndAPlainNoteIsAskedByText() throws Exception {
        body = "{\"kind\":\"text\",\"castable\":false,\"title\":null,\"destination\":{\"id\":\"journal\",\"label\":\"Journal\"},\"destinations\":[{\"id\":\"journal\",\"label\":\"Journal\"}]}";
        JSONObject p = client.preview("remember the milk").getJSONObject("preview");
        assertEquals("only that it is text is said; the text is never in the URL", "https://kiosk.example/api/v1/share/preview?text=1", gets.get(0));
        gets.clear();
        assertTrue(client.preview("https://example.com/a").has("preview"));
        gets.clear();
        assertFalse(p.getBoolean("castable"));
        assertEquals("text", p.getString("kind"));
        assertEquals("journal", p.getJSONObject("destination").getString("id"));
        body = "{\"kind\":\"text\",\"castable\":false,\"title\":null,\"destination\":null,\"destinations\":[]}";
        JSONObject none = client.preview("https://example.com/a").getJSONObject("preview");
        assertFalse(none.getBoolean("castable"));
        assertFalse("nowhere to save: no destination", none.has("destination"));
    }

    @Test public void aJournalSendIsReadAndAnUnavailableJournalIsSaidAtOnce() throws Exception {
        Destinations.Destination journal = Destinations.usable(new java.util.ArrayList<String>(), new java.util.ArrayList<String>()).find("share-journal");
        assertEquals("/api/v1/share/to/journal/text", journal.route);
        assertTrue(Destinations.isShare("share-journal"));
        body = receipt(false, "{\"kind\":\"journal\",\"ok\":true}");
        JSONObject sent = client.send(journal, "remember the milk", ID);
        assertTrue("the post goes to the server's own destination id, not the phone's share- name: " + postedUrl,
                postedUrl.startsWith("https://kiosk.example/api/v1/share/to/journal/text?"));
        assertFalse(postedUrl.contains("share-journal"));
        assertEquals("sent", sent.getString("state"));
        assertEquals("journal", sent.getJSONObject("share").getString("kind"));
        status = 503;
        body = "{\"ok\":false,\"error\":\"unavailable\"}";
        JSONObject down = client.send(journal, "remember the milk", ID);
        assertEquals("failed", down.getString("state"));
        assertEquals("unavailable", down.getString("reason"));
        status = 429;
        body = "{\"ok\":false,\"error\":\"daily_limit\",\"limit\":\"inputs\",\"retryAfterSeconds\":3600}";
        assertEquals("daily_limit", client.send(journal, "remember the milk", ID).getString("reason"));
        status = 403;
        body = "{\"ok\":false,\"error\":\"device_not_allowed\"}";
        assertEquals("device_not_allowed", client.send(journal, "remember the milk", ID).getString("reason"));
        status = 422;
        body = "{\"ok\":false,\"error\":\"unusable_input\",\"inputId\":\"" + ID + "\",\"failure\":\"not-castable\"}";
        assertEquals("not_castable", client.send(SCREEN, "remember the milk", ID).getString("reason"));
    }

    @Test public void aPlaylistPreviewKeepsItsCountNoteAndAVideosPlaylist() throws Exception {
        body = "{\"kind\":\"playlist\",\"provider\":\"youtube\",\"title\":\"Piano\",\"channel\":\"C\",\"thumbnail\":\"https://img.example/t.jpg\",\"count\":50,\"capped\":true,\"note\":\"Playing the first 50\"}";
        JSONObject p = client.preview("https://www.youtube.com/playlist?list=PLxyz").getJSONObject("preview");
        assertEquals("playlist", p.getString("kind"));
        assertEquals(50, p.getInt("count"));
        assertTrue(p.getBoolean("capped"));
        assertEquals("Playing the first 50", p.getString("note"));
        body = "{\"title\":\"One\",\"playlist\":{\"id\":\"PL1\",\"title\":\"Piano\",\"count\":24,\"capped\":false,\"internal\":1}}";
        JSONObject v = client.preview(VIDEO).getJSONObject("preview");
        assertEquals(24, v.getJSONObject("playlist").getInt("count"));
        assertEquals("Piano", v.getJSONObject("playlist").getString("title"));
        assertFalse(v.getJSONObject("playlist").has("internal"));
    }

    @Test public void theFeatureHeaderRidesTheShareAndBothRequests() throws Exception {
        body = "{\"title\":\"A\"}";
        client.preview(VIDEO);
        assertEquals("playlist", getHeaders.get(0).get("X-Daylight-Share-Features"));
        body = receipt(false, SHARE);
        client.send(SCREEN, VIDEO, ID);
        assertEquals("playlist", postedHeaders.get("X-Daylight-Share-Features"));
    }
}
