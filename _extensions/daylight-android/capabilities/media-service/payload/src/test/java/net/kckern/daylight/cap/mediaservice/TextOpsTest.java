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

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** The payload's text ops: track-text, text-anchor, text-browse, text-collections and lookup's text half (readalong B3). */
public class TextOpsTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();
    private final List<String> launched = new ArrayList<>();
    private long now = 0;

    private static final String TALK = "talk:ldsgc/ldsgc202510/12";
    private static final String TEXT = "{\"id\":\"" + TALK + "\",\"kind\":\"talk\",\"title\":\"A talk\","
            + "\"blocks\":[{\"t\":\"para\",\"lines\":[{\"text\":\"One.\"}],\"chars\":3}],"
            + "\"timing\":{\"source\":\"estimated\",\"leadInMs\":0,\"tailMs\":0},\"rev\":\"r1\"}";

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> now, launched::add);
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private JSONObject call(JSONObject request) { return cap.call(request).body; }

    private JSONObject trackText(String id) throws Exception { return call(new JSONObject().put("op", "track-text").put("id", id)); }

    private JSONObject anchor(int block, long positionMs) throws Exception {
        return call(new JSONObject().put("op", "text-anchor").put("id", TALK).put("block", block).put("positionMs", positionMs).put("rev", "r1"));
    }

    private int count(String call) {
        synchronized (api.calls) { return Collections.frequency(api.calls, call); }
    }

    private void keep(String id, String etag, String text) throws Exception {
        File f = cap.keptText().fileFor(id);
        f.getParentFile().mkdirs();
        Files.write(f.toPath(), new JSONObject().put("id", id).put("etag", etag).put("text", new JSONObject(text)).put("savedAt", 1)
                .toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void waitFor(java.util.function.BooleanSupplier done) throws Exception {
        for (int i = 0; i < 200 && !done.getAsBoolean(); i++) Thread.sleep(10);
        assertTrue("in time", done.getAsBoolean());
    }

    // ── track-text ──

    @Test public void theTextComesFromHomeThenFromMemory() throws Exception {
        api.responses.put("text " + TALK, TEXT);
        api.textEtags.put(TALK, "\"e1\"");
        JSONObject first = trackText(TALK);
        assertTrue(first.getBoolean("ok"));
        assertEquals("network", first.getString("from"));
        assertEquals("r1", first.getJSONObject("text").getString("rev"));
        assertEquals("\"e1\"", first.getString("etag"));
        JSONObject second = trackText(TALK);
        assertEquals("warm", second.getString("from"));
        assertEquals("one ask of home", 1, count("text " + TALK));
    }

    @Test public void noTextIsNoneAndKeptAsAnAnswer() throws Exception {
        api.responses.put("text " + TALK, "none");
        JSONObject r = trackText(TALK);
        assertTrue(r.getBoolean("ok"));
        assertTrue(r.getBoolean("none"));
        assertFalse(r.has("routeMissing"));
        assertTrue(trackText(TALK).getBoolean("none"));
        assertEquals(1, count("text " + TALK));
    }

    @Test public void anUnknownItemIsNone() throws Exception {
        JSONObject r = trackText(TALK);
        assertTrue(r.getBoolean("none"));
        assertFalse(r.has("routeMissing"));
    }

    @Test public void aHomeWithoutTheRouteIsNoneAndSaysSo() throws Exception {
        api.routeMissing.add(TALK);
        JSONObject r = trackText(TALK);
        assertTrue(r.getBoolean("none"));
        assertTrue(r.getBoolean("routeMissing"));
    }

    @Test public void offlineWithNothingKeptIsTheUsualUnreachable() throws Exception {
        api.down = true;
        MediaServiceCapability.Outcome o = cap.call(new JSONObject().put("op", "track-text").put("id", TALK));
        assertEquals(502, o.status);
        assertEquals("unreachable", o.body.getString("error"));
        assertTrue(o.body.has("reason"));
    }

    @Test public void aBadIdIsRefused() throws Exception {
        assertEquals(400, cap.call(new JSONObject().put("op", "track-text").put("id", "../x")).status);
    }

    @Test public void aKeptTextAnswersAtOnceAndHomeIsAskedOnlyToLearnANewerOne() throws Exception {
        cap.start();
        keep(TALK, "\"k1\"", TEXT);
        api.responses.put("text " + TALK, TEXT.replace("\"r1\"", "\"r2\""));
        api.textEtags.put(TALK, "\"e2\"");
        JSONObject r = trackText(TALK);
        assertEquals("kept", r.getString("from"));
        assertEquals("r1", r.getJSONObject("text").getString("rev"));
        assertEquals("\"k1\"", r.getString("etag"));
        waitFor(() -> count("text " + TALK) == 1);
        assertEquals("revalidated by the kept ETag", "\"k1\"", api.textIfNoneMatch.get(0));
        // The newer one waits for the next open.
        waitFor(() -> {
            try { return "warm".equals(trackText(TALK).getString("from")); } catch (Exception e) { return false; }
        });
        JSONObject next = trackText(TALK);
        assertEquals("r2", next.getJSONObject("text").getString("rev"));
        assertEquals("\"e2\"", next.getString("etag"));
    }

    @Test public void aKeptTextHomeSaysIsCurrentStaysTheKeptOne() throws Exception {
        cap.start();
        keep(TALK, "\"e1\"", TEXT);
        api.responses.put("text " + TALK, TEXT);
        api.textEtags.put(TALK, "\"e1\"");
        assertEquals("kept", trackText(TALK).getString("from"));
        waitFor(() -> count("text " + TALK) == 1);
        Thread.sleep(50);
        assertEquals("kept", trackText(TALK).getString("from"));
        assertEquals("asked again at most once a minute", 1, count("text " + TALK));
    }

    @Test public void aKeptTextOfflineIsNotCheckedWithHome() throws Exception {
        cap.start();
        keep(TALK, "\"k1\"", TEXT);
        cap.health.failed(now);
        assertEquals("kept", trackText(TALK).getString("from"));
        Thread.sleep(50);
        assertEquals(0, count("text " + TALK));
    }

    // ── text-anchor ──

    @Test public void anAnchorHomeTakesIsSentNowAndUpdatesTheTimingInMemory() throws Exception {
        api.responses.put("text " + TALK, TEXT);
        trackText(TALK);
        api.responses.put("text-anchor " + TALK, "{\"timing\":{\"source\":\"anchored\",\"starts\":[1000]},\"etag\":\"\\\"e9\\\"\"}");
        JSONObject r = anchor(0, 1000);
        assertTrue(r.getBoolean("ok"));
        assertEquals("now", r.getString("sent"));
        assertEquals("anchored", r.getJSONObject("timing").getString("source"));
        JSONObject body = api.anchorBodies.get(0);
        assertEquals(0, body.getInt("block"));
        assertEquals(1000, body.getLong("positionMs"));
        assertEquals("r1", body.getString("rev"));
        JSONObject warm = trackText(TALK);
        assertEquals("anchored", warm.getJSONObject("text").getJSONObject("timing").getString("source"));
        assertEquals("\"e9\"", warm.getString("etag"));
    }

    @Test public void aBrokenCachedCopyNeverTurnsATakenAnchorIntoAFailure() throws Exception {
        // a kept file with no text, and one that is not JSON at all: refreshing them is only a cache refresh
        for (String kept : new String[] { new JSONObject().put("id", TALK).put("etag", "\"k1\"").put("savedAt", 1).toString(), "{not json" }) {
            File f = cap.keptText().fileFor(TALK);
            f.getParentFile().mkdirs();
            Files.write(f.toPath(), kept.getBytes(StandardCharsets.UTF_8));
            api.responses.put("text-anchor " + TALK, "{\"timing\":{\"source\":\"anchored\",\"starts\":[1000]},\"etag\":\"\\\"e9\\\"\"}");
            JSONObject r = anchor(0, 1000);
            assertTrue(r.getBoolean("ok"));
            assertEquals("now", r.getString("sent"));
            assertTrue(cap.anchors().isEmpty());
        }
    }

    @Test public void anAnchorOfflineWaitsAndGoesWhenHomeAnswers() throws Exception {
        api.down = true;
        JSONObject r = anchor(3, 4000);
        assertTrue(r.getBoolean("ok"));
        assertEquals("queued", r.getString("sent"));
        assertEquals(1, cap.anchors().waiting().size());
        api.down = false;
        cap.flushPendingNow();
        assertTrue(api.calls.contains("text-anchor " + TALK));
        assertTrue(cap.anchors().isEmpty());
    }

    @Test public void aServerErrorQueuesTheAnchor() throws Exception {
        api.anchorStatus = 503;
        assertEquals("queued", anchor(3, 4000).getString("sent"));
        assertFalse(cap.anchors().isEmpty());
    }

    @Test public void anAnchorHomeRefusesIsNotQueued() throws Exception {
        api.anchorStatus = 409;
        api.anchorWhy = "order";
        JSONObject r = anchor(3, 4000);
        assertFalse(r.getBoolean("ok"));
        assertTrue(r.getBoolean("refused"));
        assertEquals("order", r.getString("why"));
        assertTrue(cap.anchors().isEmpty());
    }

    @Test public void aWaitingAnchorHomeRefusesIsDroppedAndReported() throws Exception {
        api.down = true;
        anchor(3, 4000);
        api.down = false;
        api.anchorStatus = 409;
        cap.flushPendingNow();
        assertTrue("dropped", cap.anchors().isEmpty());
        api.responses.put("text " + TALK, TEXT);
        assertTrue(trackText(TALK).getBoolean("anchorRefused"));
        assertFalse("said once", trackText(TALK).has("anchorRefused"));
    }

    @Test public void aWarmAskLeavesTheRefusalForTheNextRealOpen() throws Exception {
        api.down = true;
        anchor(3, 4000);
        api.down = false;
        api.anchorStatus = 409;
        cap.flushPendingNow();
        api.responses.put("text " + TALK, TEXT);
        // The preloader's warm: the text is fetched and kept, the one-time flag is not taken.
        JSONObject warm = call(new JSONObject().put("op", "track-text").put("id", TALK).put("warm", true));
        assertFalse(warm.has("anchorRefused"));
        JSONObject open = trackText(TALK);
        assertEquals("warm", open.getString("from"));
        assertTrue("the real open hears it", open.getBoolean("anchorRefused"));
        assertFalse("said once", trackText(TALK).has("anchorRefused"));
    }

    @Test public void anotherRefusalFromHomeSaysItsStatusAndIsNotQueued() throws Exception {
        for (int status : new int[] { 400, 403, 404 }) {
            api.anchorStatus = status;
            MediaServiceCapability.Outcome o = cap.call(new JSONObject().put("op", "text-anchor").put("id", TALK)
                    .put("block", 3).put("positionMs", 4000).put("rev", "r1"));
            assertEquals(status, o.status);
            assertFalse(o.body.getBoolean("ok"));
            assertEquals(status, o.body.getInt("status"));
            assertFalse(o.body.optBoolean("refused"));
            assertTrue(cap.anchors().isEmpty());
        }
    }

    @Test public void aBadAnchorIsRefusedHere() throws Exception {
        assertEquals(400, cap.call(new JSONObject().put("op", "text-anchor").put("id", TALK).put("block", -1).put("positionMs", 1).put("rev", "r")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "text-anchor").put("id", TALK).put("block", 1).put("positionMs", 1)).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "text-anchor").put("id", TALK).put("block", "x").put("positionMs", 1).put("rev", "r")).status);
        assertEquals(0, count("text-anchor " + TALK));
    }

    // ── text-browse and text-collections ──

    @Test public void aTextLevelIsHeldAMinuteAndServedOffline() throws Exception {
        api.responses.put("text-browse scripture/bom", "{\"id\":\"text:scripture/bom\",\"title\":\"Book of Mormon\",\"items\":[{\"id\":\"text:scripture/bom/alma\"}],\"total\":1}");
        JSONObject r = call(new JSONObject().put("op", "text-browse").put("path", "scripture/bom"));
        assertTrue(r.getBoolean("ok"));
        assertEquals("Book of Mormon", r.getString("title"));
        assertEquals(1, r.getJSONArray("items").length());
        call(new JSONObject().put("op", "text-browse").put("path", "scripture/bom"));
        assertEquals(1, count("text-browse scripture/bom"));
        now = 3_600_000;
        api.down = true;
        assertEquals("Book of Mormon", call(new JSONObject().put("op", "text-browse").put("path", "scripture/bom")).getString("title"));
    }

    @Test public void aTextPathIsPlainSegmentsOnly() throws Exception {
        assertEquals(400, cap.call(new JSONObject().put("op", "text-browse").put("path", "scripture/../x")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "text-browse").put("path", "")).status);
        assertEquals(0, api.calls.size());
    }

    @Test public void theTextCatalogIsHomesAnswer() throws Exception {
        api.responses.put("text-collections", "{\"items\":[{\"id\":\"text:scripture\",\"title\":\"Scripture\",\"kind\":\"scripture\",\"count\":5}]}");
        JSONObject r = call(new JSONObject().put("op", "text-collections"));
        assertEquals("text:scripture", r.getJSONArray("items").getJSONObject(0).getString("id"));
    }

    @Test public void aTextLevelNeverLoadedFailsOffline() throws Exception {
        api.down = true;
        assertEquals(502, cap.call(new JSONObject().put("op", "text-collections")).status);
    }

    // ── lookup's text half ──

    private static String scriptureHit() throws Exception {
        JSONObject item = new JSONObject().put("id", "readalong:scripture/bom/sebom/34541").put("title", "Alma 32")
                .put("mediaUrl", "/api/v1/proxy/x").put("itemType", "leaf")
                .put("metadata", new JSONObject().put("textKind", "scripture").put("match", new JSONObject().put("kind", "phrase")));
        JSONObject primary = new JSONObject().put("id", "singalong:primary/2").put("title", "I Am a Child of God")
                .put("mediaUrl", "/api/v1/proxy/y").put("itemType", "leaf")
                .put("metadata", new JSONObject().put("textKind", "hymn"));
        return new JSONObject().put("items", new JSONArray().put(item).put(primary)).toString();
    }

    private static final String PLEX = "{\"items\":[{\"id\":\"plex:1\",\"title\":\"Faith\",\"itemType\":\"container\","
            + "\"metadata\":{\"type\":\"album\",\"librarySectionTitle\":\"Music\"}}]}";

    private static JSONObject group(JSONObject body, String key) throws Exception {
        JSONArray groups = body.getJSONArray("groups");
        for (int i = 0; i < groups.length(); i++) if (key.equals(groups.getJSONObject(i).getString("key"))) return groups.getJSONObject(i);
        return null;
    }

    @Test public void aSearchAsksTheTextSourcesTooAndGroupsThem() throws Exception {
        api.responses.put("search faith seed 60", PLEX);
        api.responses.put("search-text faith seed", scriptureHit());
        JSONObject r = call(new JSONObject().put("op", "lookup").put("query", "faith seed"));
        assertNotNull(group(r, "albums"));
        JSONObject scripture = group(r, "scripture");
        assertNotNull(scripture);
        assertEquals("readalong:scripture/bom/sebom/34541", scripture.getJSONArray("items").getJSONObject(0).getString("contentId"));
        assertNull("Primary songs are left out", group(r, "hymns"));
        assertFalse(r.has("textLate"));
    }

    @Test public void aLateTextHalfIsDroppedAndPlexAnswersAlone() throws Exception {
        api.responses.put("search faith seed 60", PLEX);
        api.responses.put("search-text faith seed", scriptureHit());
        api.delayMs.put("search-text faith seed", 3_000L);
        long started = System.nanoTime();
        JSONObject r = call(new JSONObject().put("op", "lookup").put("query", "faith seed"));
        long tookMs = (System.nanoTime() - started) / 1_000_000;
        assertTrue("within 3 s: " + tookMs, tookMs < 3_000);
        assertTrue(r.getBoolean("textLate"));
        assertNotNull(group(r, "albums"));
        assertNull(group(r, "scripture"));
        // Not remembered without its text half: the next ask tries again.
        api.delayMs.clear();
        assertNotNull(group(call(new JSONObject().put("op", "lookup").put("query", "faith seed")), "scripture"));
    }

    @Test public void aFailedTextHalfLeavesPlexsAnswer() throws Exception {
        api.responses.put("search faith seed 60", PLEX);
        api.responses.put("search-text faith seed", "{not json");
        JSONObject r = call(new JSONObject().put("op", "lookup").put("query", "faith seed"));
        assertTrue(r.getBoolean("textLate"));
        assertNotNull(group(r, "albums"));
    }

    // ── follow-up: own threads, Plex failing alone, warm revalidation, anchors not sent vs maybe sent ──

    @Test public void theTextHalfRunsOnItsOwnBoundedThreadsAndNeverHoldsUpTheAuthors() throws Exception {
        List<Thread> slow = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            String q = "slow" + i;
            api.responses.put("search " + q + " 60", PLEX);
            api.delayMs.put("search-text " + q, 2_000L);
            Thread t = new Thread(() -> call(lookupOf(q)));
            slow.add(t);
            t.start();
        }
        Thread.sleep(100);
        api.responses.put("search tolkien 60", "{\"items\":[{\"id\":\"plex:50\",\"title\":\"J. R. R. Tolkien\",\"itemType\":\"container\","
                + "\"metadata\":{\"type\":\"artist\",\"librarySectionTitle\":\"Audiobooks\"}}]}");
        api.responses.put("list plex:50 8 0", "{\"items\":[{\"id\":\"plex:51\",\"title\":\"The Hobbit\",\"itemType\":\"container\"}]}");
        long started = System.nanoTime();
        JSONObject r = call(lookupOf("tolkien"));
        long tookMs = (System.nanoTime() - started) / 1_000_000;
        assertTrue("the author's books still come: " + r, group(r, "books").toString().contains("The Hobbit"));
        assertTrue("never past the text wait and the author fan-out: " + tookMs, tookMs < 4_000);
        for (Thread t : slow) t.join(10_000);
        assertTrue("at most two text searches at once: " + api.textSearchesAtOnce.get(), api.textSearchesAtOnce.get() <= 2);
        synchronized (api.textSearchThreads) {
            for (String name : api.textSearchThreads) assertEquals(MediaServiceCapability.TEXT_SEARCH_THREAD, name);
        }
    }

    private static JSONObject lookupOf(String q) {
        try { return new JSONObject().put("op", "lookup").put("query", q); } catch (Exception e) { throw new IllegalStateException(e); }
    }

    @Test public void plexFailingAloneLeavesTheTextHalfAndHomeIsNotOffline() throws Exception {
        api.plexDown = true;
        api.responses.put("search-text faith seed", scriptureHit());
        JSONObject r = call(lookupOf("faith seed"));
        assertTrue(r.getBoolean("plexLate"));
        assertFalse(r.getBoolean("offline"));
        assertFalse(r.has("reason"));
        assertNotNull(group(r, "scripture"));
        assertFalse("home answered: not marked down", cap.health.down(now));
        // Not remembered: the next ask tries Plex again.
        api.plexDown = false;
        api.responses.put("search faith seed 60", PLEX);
        assertNotNull(group(call(lookupOf("faith seed")), "albums"));
    }

    @Test public void bothHalvesFailingIsOffline() throws Exception {
        api.plexDown = true;
        api.delayMs.put("search-text faith seed", 3_000L);
        JSONObject r = call(lookupOf("faith seed"));
        assertTrue(r.getBoolean("offline"));
        assertEquals("unreachable", r.getString("reason"));
        assertTrue(cap.health.down(now));
    }

    @Test public void aWarmTextIsCheckedWithItsEtagAMinuteLaterAndTheNewerOneShowsAtTheNextOpen() throws Exception {
        cap.start();
        api.responses.put("text " + TALK, TEXT);
        api.textEtags.put(TALK, "\"e1\"");
        assertEquals("network", trackText(TALK).getString("from"));
        now = 30_000;
        assertEquals("warm", trackText(TALK).getString("from"));
        Thread.sleep(50);
        assertEquals("not within the minute", 1, count("text " + TALK));
        api.responses.put("text " + TALK, TEXT.replace("\"r1\"", "\"r2\""));
        api.textEtags.put(TALK, "\"e2\"");
        now = 61_000;
        JSONObject shown = trackText(TALK);
        assertEquals("the reader keeps what it has", "r1", shown.getJSONObject("text").getString("rev"));
        waitFor(() -> count("text " + TALK) == 2);
        assertEquals("\"e1\"", api.textIfNoneMatch.get(1));
        waitFor(() -> {
            try { return "r2".equals(trackText(TALK).getJSONObject("text").getString("rev")); } catch (Exception e) { return false; }
        });
        assertEquals("\"e2\"", trackText(TALK).getString("etag"));
    }

    @Test public void afterTheWarmTextExpiresTheFetchSendsTheEtagAnd304ReusesIt() throws Exception {
        api.responses.put("text " + TALK, TEXT);
        api.textEtags.put(TALK, "\"e1\"");
        trackText(TALK);
        now = DetailCache.TTL_MS + 120_000;
        JSONObject r = trackText(TALK);
        assertEquals("network", r.getString("from"));
        assertEquals(2, count("text " + TALK));
        assertEquals("\"e1\"", api.textIfNoneMatch.get(1));
        assertEquals("r1", r.getJSONObject("text").getString("rev"));
        assertEquals("\"e1\"", r.getString("etag"));
    }

    @Test public void aFailedBackgroundCheckMarksHomeDown() throws Exception {
        cap.start();
        keep(TALK, "\"k1\"", TEXT);
        api.down = true;
        assertEquals("kept", trackText(TALK).getString("from"));
        waitFor(() -> cap.health.down(now));
    }

    @Test public void theChecksRememberedAreOnlyTheLastMinutes() throws Exception {
        api.responses.put("text talk:a/1", TEXT);
        api.responses.put("text talk:a/2", TEXT);
        trackText("talk:a/1");
        trackText("talk:a/2");
        assertEquals(2, cap.textCheckedSize());
        now = 120_000;
        cap.call(new JSONObject().put("op", "track-text").put("id", "talk:a/3"));
        assertEquals(1, cap.textCheckedSize());
    }

    @Test public void anAnchorThatNeverWentOutIsQueuedAndOneThatTimedOutAfterSendingSaysItMayHaveGone() throws Exception {
        api.anchorThrows = new net.kckern.daylight.core.backend.Http.NotSentException(new java.io.IOException("no route"));
        JSONObject notSent = anchor(3, 4000);
        assertEquals("queued", notSent.getString("sent"));
        assertFalse(notSent.has("maybeSent"));
        api.anchorThrows = new java.net.SocketTimeoutException("read timed out");
        JSONObject maybe = anchor(4, 5000);
        assertEquals("queued", maybe.getString("sent"));
        assertTrue(maybe.getBoolean("maybeSent"));
        assertEquals(2, cap.anchors().waiting().size());
    }

    // ── keeping the text with a kept item (B16) ──

    private static final String CONF = "text:talk/ldsgc/ldsgc202510";
    private static final String TALK2 = "talk:ldsgc/ldsgc202510/13";

    private static JSONObject talkItem(String id) throws Exception {
        String n = id.substring(id.lastIndexOf('/') + 1);
        return new JSONObject().put("contentId", id).put("title", "Talk " + n).put("mediaType", "video")
                .put("mediaUrl", "/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/" + n).put("duration", 796)
                .put("album", "October 2025").put("resumable", true)
                .put("metadata", new JSONObject().put("textKind", "talk").put("picture", true));
    }

    private void talksQueued() throws Exception {
        api.responses.put("queue " + TALK, new JSONObject().put("items", new JSONArray().put(talkItem(TALK))).toString());
        api.responses.put("queue " + CONF, new JSONObject().put("items", new JSONArray().put(talkItem(TALK)).put(talkItem(TALK2))).toString());
        api.responses.put("text " + TALK, TEXT);
        api.textEtags.put(TALK, "\"e1\"");
        api.responses.put("text " + TALK2, TEXT.replace(TALK, TALK2));
        api.textEtags.put(TALK2, "\"f1\"");
    }

    private JSONObject keepOp(String id, String mode) throws Exception {
        return call(new JSONObject().put("op", "keep").put("id", id).put("mode", mode));
    }

    private static void allSound(JSONObject answer) throws Exception {
        JSONArray tracks = answer.getJSONArray("tracks");
        assertTrue(answer.toString(), tracks.length() > 0);
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject t = tracks.getJSONObject(i);
            assertTrue("the rendition, never the mp4: " + t, t.getString("url").endsWith("?stream=audio"));
            assertFalse(t.has("picture"));
            assertEquals("audio/mp4", t.getString("mime"));
            assertEquals("talk", t.getString("textKind"));
        }
    }

    @Test public void keepingASingleTalkKeepsItsSoundAndItsText() throws Exception {
        talksQueued();
        JSONObject k = keepOp(TALK, "keep");
        assertTrue(k.toString(), k.getBoolean("ok"));
        assertEquals("a single talk queues as that one talk", 1, k.getJSONArray("tracks").length());
        allSound(k);
        assertTrue(cap.kept().get(TALK).getJSONArray("tracks").getJSONObject(0).getString("url").endsWith("?stream=audio"));
        cap.awaitKeptTexts();
        JSONObject kept = cap.keptText().read(TALK);
        assertEquals("\"e1\"", kept.getString("etag"));
        assertEquals("r1", kept.getJSONObject("text").getString("rev"));
        assertEquals("the first keep asks without an ETag", "", api.textIfNoneMatch.get(0));
        // Now playing reads it from the phone.
        assertEquals("kept", trackText(TALK).getString("from"));
    }

    @Test public void aPreviewIsTheSoundAndKeepsNoText() throws Exception {
        talksQueued();
        allSound(keepOp(TALK, "preview"));
        cap.awaitKeptTexts();
        assertNull(cap.keptText().read(TALK));
        assertEquals(0, count("text " + TALK));
    }

    @Test public void anAutomaticKeepOfATalkIsItsSoundWithItsText() throws Exception {
        talksQueued();
        JSONObject k = call(new JSONObject().put("op", "keep").put("id", "c:" + CONF).put("mode", "keep").put("auto", true)
                .put("only", new JSONArray().put(TALK)));
        assertTrue(k.toString(), k.getBoolean("ok"));
        assertEquals(1, k.getJSONArray("tracks").length());
        allSound(k);
        cap.awaitKeptTexts();
        assertNotNull(cap.keptText().read(TALK));
        assertNull("only what the automatic keep holds", cap.keptText().read(TALK2));
    }

    @Test public void aKeptConferenceIsEveryTalksSoundAndText() throws Exception {
        talksQueued();
        JSONObject k = keepOp("c:" + CONF, "keep");
        assertEquals(2, k.getJSONArray("tracks").length());
        allSound(k);
        cap.awaitKeptTexts();
        assertEquals("\"e1\"", cap.keptText().read(TALK).getString("etag"));
        assertEquals("\"f1\"", cap.keptText().read(TALK2).getString("etag"));
    }

    @Test public void aRefreshWithANewETagReplacesTheTextAndOneWithTheSameKeepsIt() throws Exception {
        talksQueued();
        keepOp(TALK, "keep");
        cap.awaitKeptTexts();
        long savedAt = cap.keptText().read(TALK).getLong("savedAt");
        now = 5_000;
        allSound(keepOp(TALK, "refresh"));
        cap.awaitKeptTexts();
        assertEquals("revalidated with the kept ETag", "\"e1\"", api.textIfNoneMatch.get(api.textIfNoneMatch.size() - 1));
        assertEquals("a 304 leaves it as it was", savedAt, cap.keptText().read(TALK).getLong("savedAt"));
        // Home's timing changed (same rev, new ETag): the kept copy takes it.
        api.responses.put("text " + TALK, TEXT.replace("\"estimated\"", "\"anchored\""));
        api.textEtags.put(TALK, "\"e2\"");
        keepOp(TALK, "refresh");
        cap.awaitKeptTexts();
        JSONObject kept = cap.keptText().read(TALK);
        assertEquals("\"e2\"", kept.getString("etag"));
        assertEquals("anchored", kept.getJSONObject("text").getJSONObject("timing").getString("source"));
    }

    @Test public void aTextThatFailsLeavesTheKeepReadyAndWhatWasKept() throws Exception {
        talksQueued();
        api.responses.remove("text " + TALK);
        JSONObject k = keepOp(TALK, "keep");
        assertTrue("the keep stands without its text", k.getBoolean("ok"));
        cap.awaitKeptTexts();
        assertNotNull(cap.kept().get(TALK));
        assertNull(cap.keptText().read(TALK));
        // Kept once; home fails and has none later: the kept text stays as it was.
        api.responses.put("text " + TALK, TEXT);
        keepOp(TALK, "refresh");
        cap.awaitKeptTexts();
        assertNotNull(cap.keptText().read(TALK));
        api.responses.put("text " + TALK, "none");
        api.textEtags.remove(TALK);
        keepOp(TALK, "refresh");
        api.responses.remove("text " + TALK);
        keepOp(TALK, "refresh");
        cap.awaitKeptTexts();
        assertEquals("r1", cap.keptText().read(TALK).getJSONObject("text").getString("rev"));
    }

    @Test public void offlineAKeptItemWithoutItsTextSaysSoAndIsNotAFailure() throws Exception {
        talksQueued();
        api.responses.remove("text " + TALK);
        keepOp(TALK, "keep");
        cap.awaitKeptTexts();
        api.down = true;
        JSONObject r = trackText(TALK);
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertTrue(r.getBoolean("none"));
        assertTrue(r.getBoolean("notKept"));
        // Nothing remembered: with home back, the next open asks.
        api.down = false;
        api.responses.put("text " + TALK, TEXT);
        assertEquals("network", trackText(TALK).getString("from"));
        // Not kept at all: offline is still the usual unreachable.
        api.down = true;
        assertEquals(502, cap.call(new JSONObject().put("op", "track-text").put("id", TALK2)).status);
    }

    @Test public void theKeptListCountsTheTextAndRemovingTheKeepRemovesIt() throws Exception {
        talksQueued();
        keepOp("c:" + CONF, "keep");
        cap.awaitKeptTexts();
        JSONObject list = call(new JSONObject().put("op", "kept"));
        JSONObject item = list.getJSONArray("items").getJSONObject(0);
        assertEquals(cap.keptText().bytes(TALK) + cap.keptText().bytes(TALK2), item.getLong("textBytes"));
        // Another kept collection still holds TALK: only TALK2's text may go.
        keepOp(TALK, "keep");
        call(new JSONObject().put("op", "unkeep").put("id", CONF));
        assertNotNull("not deleted before the audio's rule says so", cap.keptText().read(TALK2));
        call(new JSONObject().put("op", "kept"));
        assertNull(cap.keptText().read(TALK2));
        assertNotNull(cap.keptText().read(TALK));
    }

    /** A talk kept as its mp4 (before talks were kept by their sound) is answered as its rendition: the shell fetches the sound. */
    @Test public void aTalkKeptAsItsPictureIsListedAsItsSound() throws Exception {
        JSONObject mp4 = new JSONObject().put("id", TALK).put("url", "https://kiosk.example/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12")
                .put("title", "T").put("durationMs", 796_000).put("textKind", "talk").put("picture", true).put("mime", "video/mp4");
        cap.kept().save(TALK, "T", null, new JSONArray().put(mp4), 1);
        JSONObject t = call(new JSONObject().put("op", "kept")).getJSONArray("items").getJSONObject(0).getJSONArray("tracks").getJSONObject(0);
        assertEquals(mp4.getString("url") + "?stream=audio", t.getString("url"));
        assertFalse(t.has("picture"));
        assertEquals("audio/mp4", t.getString("mime"));
    }

    /** A text home refuses (404, or a 502 on one talk) never stops the others' texts; only unreachable does. */
    @Test public void aRefusedTextNeverStopsTheRestOfTheKeep() throws Exception {
        talksQueued();
        api.responses.remove("text " + TALK);   // 404
        keepOp("c:" + CONF, "keep");
        cap.awaitKeptTexts();
        assertNull(cap.keptText().read(TALK));
        assertNotNull("the next talk's text is kept", cap.keptText().read(TALK2));
        assertFalse("a 404 is an answer, not home down", cap.health.down(now));
    }

    @Test public void aFailingTextOnOneTalkStillKeepsTheNext() throws Exception {
        talksQueued();
        api.textStatus.put(TALK, 502);
        keepOp("c:" + CONF, "keep");
        cap.awaitKeptTexts();
        assertNull(cap.keptText().read(TALK));
        assertNotNull(cap.keptText().read(TALK2));
    }

    /** A keep removed while its texts were being fetched leaves no text behind. */
    @Test public void noTextIsWrittenForATrackNoKeepHolds() throws Exception {
        talksQueued();
        api.delayMs.put("text " + TALK, 300L);
        keepOp(TALK, "keep");
        call(new JSONObject().put("op", "unkeep").put("id", TALK));
        cap.awaitKeptTexts();
        assertNull(cap.keptText().read(TALK));
    }

    /** Already kept whole, or a re-sync whose release was refused: the texts are revalidated all the same. */
    @Test public void theEarlyAnswersOfAKeepStillRevalidateTheTexts() throws Exception {
        talksQueued();
        keepOp(TALK, "keep");
        cap.awaitKeptTexts();
        api.textEtags.put(TALK, "\"e2\"");
        api.responses.put("text " + TALK, TEXT.replace("\"r1\"", "\"r2\""));
        // A scoped keep of what is kept whole answers early.
        call(new JSONObject().put("op", "keep").put("id", "p:" + TALK).put("mode", "keep").put("only", new JSONArray().put(TALK)));
        cap.awaitKeptTexts();
        assertEquals("\"e2\"", cap.keptText().read(TALK).getString("etag"));
        // A re-sync that would drop more than half of a list keeps it all, and its texts are asked.
        keepOp("c:" + CONF, "keep");
        cap.awaitKeptTexts();
        api.textEtags.put(TALK2, "\"f2\"");
        api.responses.put("queue " + CONF, new JSONObject().put("items", new JSONArray()
                .put(talkItem("talk:ldsgc/ldsgc202510/14"))).toString());
        JSONObject r = keepOp("c:" + CONF, "refresh");
        assertTrue(r.toString(), r.optInt("releaseRefused", 0) > 0);
        cap.awaitKeptTexts();
        assertEquals("\"f2\"", cap.keptText().read(TALK2).getString("etag"));
    }

    @Test public void leftoverTmpFilesAreSweptOnStart() throws Exception {
        File dir = cap.keptText().fileFor(TALK).getParentFile();
        dir.mkdirs();
        File stray = new File(dir, KeptCollections.fileName(TALK) + ".tmp");
        Files.write(stray.toPath(), "{".getBytes(StandardCharsets.UTF_8));
        cap.start();
        cap.awaitKeptTexts();
        assertFalse(stray.exists());
    }
}
