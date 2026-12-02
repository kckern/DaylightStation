package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.spi.LinkHandler;
import net.kckern.daylight.core.testing.FakeContext;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class MediaServiceCapabilityTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();
    private final List<String> launched = new ArrayList<>();
    private long now = 0;

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> now, launched::add);
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private JSONObject browse(String parent, int page, int pageSize) throws Exception {
        Map<String, String> q = new HashMap<>();
        q.put("parent", parent);
        q.put("page", String.valueOf(page));
        q.put("pageSize", String.valueOf(pageSize));
        return TestCore.call(core, "GET", "/media/browse", q, null);
    }

    private JSONObject post(String path, String body) throws Exception { return TestCore.call(core, "POST", path, null, body); }

    private LinkHandler mediaLink() {
        for (LinkHandler h : core.services().all(LinkHandler.class)) if ("media".equals(h.kind())) return h;
        throw new AssertionError("no media link handler");
    }

    @Test public void theRootIsTheConfiguredTabs() throws Exception {
        JSONObject r = browse("root", 0, 50);
        assertEquals(200, r.getInt("_status"));
        assertEquals("recent", r.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("catalog", r.getJSONArray("items").getJSONObject(1).getString("id"));
        assertEquals("the root needs no request", 0, api.calls.size());
    }

    @Test public void aContainerIsAskedForAPageAtATime() throws Exception {
        api.responses.put("list plex:9 50 0", "{\"total\":120,\"items\":[{\"id\":\"plex:10\",\"title\":\"Album\",\"itemType\":\"container\"}]}");
        JSONObject r = browse("c:plex:9", 0, 5000);
        assertEquals("the level size is the setting, whatever the browser asks for", "c:plex:10", r.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("m:50|plex:9", r.getJSONArray("items").getJSONObject(1).getString("id"));

        api.responses.put("list plex:9 50 50", "{\"total\":120,\"items\":[{\"id\":\"plex:60\",\"title\":\"Later\",\"itemType\":\"container\"}]}");
        assertEquals("c:plex:60", browse("m:50|plex:9", 0, 50).getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("a browser's own second page is empty: a level is one page and a way to the rest",
                0, browse("c:plex:9", 1, 50).getJSONArray("items").length());
    }

    @Test public void theRecentTabAsksForTheConfiguredNumber() throws Exception {
        core.settings().set("media.recentLimit", 12);
        api.responses.put("recent 12", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"So What\",\"type\":\"track\"}]}");
        assertEquals("p:plex:11", browse("recent", 0, 50).getJSONArray("items").getJSONObject(0).getString("id"));
    }

    @Test public void thePlayerRulesCarryThePreloadLimits() throws Exception {
        JSONObject d = cap.call(new JSONObject().put("op", "playerRules")).body;
        assertEquals(5, d.getInt("preloadMusic"));
        assertEquals(3, d.getInt("preloadLongFormMin"));
        assertEquals(30, d.getInt("preloadVideoSec"));
        assertEquals(512, d.getInt("preloadCacheMb"));
        assertEquals("full", d.getString("preloadMetered"));
        core.settings().set("media.preloadMusic", 8);
        core.settings().set("media.preloadMetered", "covers");
        d = cap.call(new JSONObject().put("op", "playerRules")).body;
        assertEquals(8, d.getInt("preloadMusic"));
        assertEquals("covers", d.getString("preloadMetered"));
        try { core.settings().set("media.preloadMetered", "always"); fail("the rule lets a bad value through"); }
        catch (RuntimeException expected) { }
        try { core.settings().set("media.preloadMusic", 50); fail("the range lets a bad value through"); }
        catch (RuntimeException expected) { }
    }

    @Test public void aLevelIsServedFromMemoryWhileItIsFreshAndWhenTheBackendIsOutOfReach() throws Exception {
        api.responses.put("recent 30", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"So What\",\"type\":\"track\"}]}");
        browse("recent", 0, 50);
        browse("recent", 0, 50);
        assertEquals(1, api.calls.size());
        now = 3_600_000;
        api.down = true;
        JSONObject stale = browse("recent", 0, 50);
        assertEquals(200, stale.getInt("_status"));
        assertEquals(1, stale.getJSONArray("items").length());
    }

    @Test public void whenTheBackendIsOutOfReachAndNothingIsKnownBrowseFailsInsteadOfShowingAnEmptyShelf() throws Exception {
        api.down = true;
        JSONObject r = browse("recent", 0, 50);
        assertEquals(502, r.getInt("_status"));
        assertEquals("unreachable", r.getString("error"));
    }

    @Test public void aFailedBrowseSaysWhyHomeDidNotAnswer() throws Exception {
        api.down = true;
        assertEquals("unreachable", browse("recent", 0, 50).getString("reason"));
    }

    @Test public void anOfflineSearchAndLibrarySayWhyAlongsideWhatIsKept() throws Exception {
        api.down = true;
        MediaServiceCapability.Outcome found = cap.call(new JSONObject().put("op", "lookup").put("query", "abbey"));
        assertTrue(found.body.getBoolean("offline"));
        assertEquals("unreachable", found.body.getString("reason"));
        MediaServiceCapability.Outcome library = cap.call(new JSONObject().put("op", "library"));
        assertTrue(library.body.getBoolean("offline"));
        assertEquals("unreachable", library.body.getString("reason"));
    }

    /** The log store must be able to say which branch of the search failed and how (shell logs search.query with these). */
    @Test public void aFailedSearchNamesTheBranchThatFailedAndTheFailure() throws Exception {
        api.down = true;
        JSONObject found = cap.call(new JSONObject().put("op", "lookup").put("query", "abbey")).body;
        assertEquals("search", found.getString("branch"));
        assertEquals("unreachable", found.getString("reason"));
        assertEquals("the exception class the fake throws", "IOException", found.getString("failure"));
    }

    private static String recentWith(String... ids) throws Exception {
        org.json.JSONArray items = new org.json.JSONArray();
        for (String id : ids) items.put(new JSONObject().put("contentId", id).put("title", "Book " + id).put("type", "track")
                .put("playhead", 600).put("duration", 7200));
        return new JSONObject().put("items", items).toString();
    }

    /** Remove from Continue listening: gone at once, sent home, and offline it holds and goes out later. */
    @Test public void aContinueHideHoldsOfflineAndIsSentWhenHomeAnswers() throws Exception {
        api.responses.put("recent 50", recentWith("plex:1", "plex:2"));
        api.down = true;
        MediaServiceCapability.Outcome hid = cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:1").put("hidden", true));
        assertEquals(200, hid.status);
        assertFalse(hid.body.getBoolean("sent"));
        // Home answers the list but not yet the hide: the card stays away here.
        api.down = false;
        api.hideStatus = 503;
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "continue")).body.getJSONArray("items");
        assertEquals(1, items.length());
        assertEquals("plex:2", items.getJSONObject(0).getString("contentId"));
        assertTrue(api.hides.isEmpty());
        // Home takes it; from then on its own list leaves the item out.
        api.hideStatus = 200;
        api.responses.put("recent 50", recentWith("plex:2"));
        assertEquals(1, cap.call(new JSONObject().put("op", "continue")).body.getJSONArray("items").length());
        assertEquals(java.util.Arrays.asList("+plex:1"), api.hides);
        // Undo: a request of its own once home has the hide.
        cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:1").put("hidden", false));
        assertEquals(java.util.Arrays.asList("+plex:1", "-plex:1"), api.hides);
    }

    /** Home not answering: Continue shows the kept books this phone started (acceptance 212: the whole section vanished). */
    @Test public void continueOfflineShowsTheKeptStartedBook() throws Exception {
        org.json.JSONArray parts = new org.json.JSONArray();
        for (int i = 1; i <= 2; i++) parts.put(new JSONObject().put("id", "plex:50" + i).put("url", "https://home.example/s/" + i)
                .put("title", "Part " + i).put("durationMs", 2_400_000));
        cap.kept().saveUnit("plex:50", "A Kept Book", null, parts, 1, "book", "plex:900");
        cap.positions().keep(new JSONObject().put("assetId", "plex:501").put("seconds", 600).put("observedAt", 7));
        cap.keptReadyForTest(id -> id.equals("plex:50"));
        api.down = true;
        MediaServiceCapability.Outcome out = cap.call(new JSONObject().put("op", "continue"));
        assertEquals(200, out.status);
        assertTrue(out.body.getBoolean("offline"));
        org.json.JSONArray items = out.body.getJSONArray("items");
        assertEquals(1, items.length());
        assertEquals("A Kept Book", items.getJSONObject(0).getString("title"));
        assertEquals(600, items.getJSONObject(0).getLong("playhead"));
        assertEquals("not home's, and not an error", 0, out.body.getInt("reviewCount"));
    }

    private void keptStartedBook() throws Exception {
        org.json.JSONArray parts = new org.json.JSONArray();
        for (int i = 1; i <= 2; i++) parts.put(new JSONObject().put("id", "plex:50" + i).put("url", "https://home.example/s/" + i)
                .put("title", "Part " + i).put("durationMs", 2_400_000));
        cap.kept().saveUnit("plex:50", "A Kept Book", null, parts, 1, "book", "plex:900");
        cap.positions().keep(new JSONObject().put("assetId", "plex:501").put("seconds", 600).put("observedAt", 7));
        cap.keptReadyForTest(id -> id.equals("plex:50"));
    }

    private JSONObject resolvedStart(String id) throws Exception {
        JSONObject body = cap.call(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put(id))).body;
        return body.getJSONArray("tracks").getJSONObject(body.optInt("startIndex", 0));
    }

    /** Readalong spec 5.9: a kept book offline says when the phone heard its place, so the shell steps back. */
    @Test public void aKeptItemOfflineCarriesWhenThePhoneHeardItsPlace() throws Exception {
        keptStartedBook();
        api.down = true;
        JSONObject t = resolvedStart("c:plex:50");
        assertEquals("plex:501", t.getString("id"));
        assertEquals(7, t.getLong("lastPlayedAtMs"));
    }

    /** Home's place wins for a kept book: its time comes from home's recent row, when it says one. */
    @Test public void aKeptItemTakesHomesTimeWithHomesPlace() throws Exception {
        keptStartedBook();
        // A household recent row as home writes it: the stored stamp and the same moment zoned.
        api.responses.put("recent 100", "{\"items\":[{\"contentId\":\"plex:501\",\"playhead\":900,"
                + "\"lastPlayed\":\"2026-11-26 21:15:00\",\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\"}]}");
        JSONObject body = cap.call(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("c:plex:50"))).body;
        assertEquals(900_000, body.getLong("startPositionMs"));
        assertEquals(java.time.OffsetDateTime.parse("2026-11-26T21:15:00-08:00").toInstant().toEpochMilli(),
                body.getJSONArray("tracks").getJSONObject(body.getInt("startIndex")).getLong("lastPlayedAtMs"));
        // A row with no zoned time (a bare stamp): home's place, no time, no step back.
        api.responses.put("recent 100", "{\"items\":[{\"contentId\":\"plex:501\",\"playhead\":900,"
                + "\"lastPlayed\":\"2026-11-26 21:15:00\"}]}");
        body = cap.call(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("c:plex:50"))).body;
        assertEquals(900_000, body.getLong("startPositionMs"));
        assertFalse(body.getJSONArray("tracks").getJSONObject(body.getInt("startIndex")).has("lastPlayedAtMs"));
    }

    /** A place heard here and not yet sent wins over home's: its time is when the phone heard it. */
    @Test public void anUnsentPlaceCarriesWhenThePhoneHeardIt() throws Exception {
        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"title\":\"Loose\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/99\","
                + "\"duration\":600,\"resume_position\":30,\"resumable\":true,\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\"}");
        api.logStatus = 503;
        cap.pending().keep(new JSONObject().put("assetId", "plex:99").put("seconds", 120).put("observedAt", 1_800_000_000_000L));
        JSONObject body = cap.call(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("p:plex:99"))).body;
        assertEquals(120_000, body.getLong("startPositionMs"));
        assertEquals(1_800_000_000_000L, body.getJSONArray("tracks").getJSONObject(0).getLong("lastPlayedAtMs"));
    }

    @Test public void continueFallsBackOfflineOnAServerErrorAndOnATransportFailureButNotOnA404() throws Exception {
        keptStartedBook();
        api.continueStatus = 500;
        assertTrue(cap.call(new JSONObject().put("op", "continue")).body.getBoolean("offline"));
        api.continueStatus = 0;
        api.down = true;
        assertTrue(cap.call(new JSONObject().put("op", "continue")).body.getBoolean("offline"));
        api.down = false;
        api.continueStatus = 404;
        MediaServiceCapability.Outcome notFound = cap.call(new JSONObject().put("op", "continue"));
        assertEquals("a 404 (and no recent list) is an error, not offline rows", 404, notFound.status);
    }

    @Test public void aBugInTheContinueReadIsNotHomeBeingDown() throws Exception {
        keptStartedBook();
        api.continueBoom = true;
        MediaServiceCapability.Outcome out = cap.call(new JSONObject().put("op", "continue"));
        assertTrue("an error, not offline rows", out.status >= 400);
        assertFalse("home is not marked down by a RuntimeException", cap.health.down(0));
    }

    @Test public void aBookStillDownloadingIsNotInOfflineContinue() throws Exception {
        keptStartedBook();
        cap.keptReadyForTest(id -> false);
        api.down = true;
        assertEquals(0, cap.call(new JSONObject().put("op", "continue")).body.getJSONArray("items").length());
    }

    /** A home without the route keeps the hide waiting on the phone (the card stays gone) until it is updated. */
    @Test public void aHomeWithoutTheHideRouteKeepsItWaiting() throws Exception {
        api.responses.put("recent 50", recentWith("plex:1"));
        api.hideStatus = 404;
        cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:1").put("hidden", true));
        assertEquals(0, cap.call(new JSONObject().put("op", "continue")).body.getJSONArray("items").length());
        api.hideStatus = 200;
        cap.call(new JSONObject().put("op", "continue"));
        assertEquals(java.util.Arrays.asList("+plex:1"), api.hides);
    }

    /** Mark finished from a Continue card marks every part of its book, by the book's id. */
    @Test public void markFinishedFromContinueMarksTheWholeBook() throws Exception {
        api.responses.put("info plex:12", new JSONObject().put("metadata", new JSONObject().put("albumId", "10")).toString());
        api.responses.put("list plex:10 200 0", new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:11").put("itemType", "leaf"))
                .put(new JSONObject().put("id", "plex:12").put("itemType", "leaf"))).toString());
        MediaServiceCapability.Outcome out = cap.call(new JSONObject().put("op", "book-finished").put("contentId", "plex:12"));
        assertEquals(2, out.body.getInt("marked"));
        assertEquals("plex:10", out.body.getString("book"));
        assertEquals(java.util.Arrays.asList("plex:11=true", "plex:12=true"), api.marked);
        assertEquals(java.util.Arrays.asList("+plex:12"), api.hides);
    }

    /** Undo of Mark finished: the parts are not finished again and the card's place is put back. */
    @Test public void undoOfMarkFinishedPutsThePlaceBack() throws Exception {
        api.responses.put("info plex:12", new JSONObject().put("metadata", new JSONObject().put("albumId", "10")).toString());
        api.responses.put("list plex:10 200 0", new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:12").put("itemType", "leaf"))).toString());
        cap.call(new JSONObject().put("op", "book-finished").put("contentId", "plex:12").put("finished", false)
                .put("restoreSeconds", 600).put("durationSeconds", 6000).put("title", "Part"));
        assertEquals(java.util.Arrays.asList("plex:12=false"), api.marked);
        assertEquals(1, api.logged.size());
        assertEquals(600, api.logged.get(0).getLong("seconds"));
        assertEquals("plex:12", api.logged.get(0).getString("assetId"));
    }

    /** The kinds are asked of home; a home without the route falls back to the title rule. */
    @Test public void libraryKindsComeFromHome() throws Exception {
        api.responses.put("audioLibraries", new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/9/all").put("title", "Audiobooks").put("kind", "talks"))).toString());
        assertEquals("talks", cap.kinds().of("Audiobooks", "9"));
        assertTrue(cap.kinds().fromHome);
    }

    /** Save as playlist: the content ids go home in order; anything else is dropped. */
    @Test public void saveAsPlaylistSendsTheContentIdsInOrderAndDropsTheRest() throws Exception {
        org.json.JSONArray items = new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:3").put("title", "Third"))
                .put(new JSONObject().put("id", "javascript:alert(1)"))
                .put(new JSONObject().put("id", "plex:1").put("title", "First"));
        MediaServiceCapability.Outcome made = cap.call(new JSONObject().put("op", "save-playlist")
                .put("title", "Queue 2026-11-26").put("items", items));
        assertEquals(200, made.status);
        assertEquals("menu:queue", made.body.getString("id"));
        org.json.JSONArray sent = api.savedPlaylist.getJSONArray("items");
        assertEquals(2, sent.length());
        assertEquals("plex:3", sent.getJSONObject(0).getString("id"));
        assertEquals("plex:1", sent.getJSONObject(1).getString("id"));
        assertEquals(400, cap.call(new JSONObject().put("op", "save-playlist").put("title", "")
                .put("items", items)).status);
    }

    @Test public void anIdThatIsNotOneOfTheTreesIsRefused() throws Exception {
        assertEquals(400, browse("https://evil.example/", 0, 50).getInt("_status"));
        assertEquals(400, browse("p:plex:11", 0, 50).getInt("_status"));
        assertEquals(0, api.calls.size());
    }

    @Test public void twoQueueEntriesEndingInOneUpdateEachSendOneNaturalReport() throws Exception {
        post("/media/event", "{\"id\":\"plex:11\",\"positionMs\":500,\"durationMs\":500,\"state\":\"ended\"}");
        post("/media/event", "{\"id\":\"plex:12\",\"positionMs\":700,\"durationMs\":700,\"state\":\"transition\"}");
        post("/media/event", "{\"id\":\"plex:12\",\"positionMs\":700,\"durationMs\":700,\"state\":\"ended\"}");

        assertEquals(2, api.logged.size());
        assertEquals("plex:11", api.logged.get(0).getString("assetId"));
        assertEquals("plex:12", api.logged.get(1).getString("assetId"));
        for (JSONObject report : api.logged) {
            assertTrue(report.getBoolean("naturalEnd"));
            assertEquals(0, report.getLong("seconds"));
            assertEquals(100.0, report.getDouble("percent"), 0.001);
        }
    }

    @Test public void eventsBecomePlayLogCalls() throws Exception {
        now = 30_000;
        JSONObject r = post("/media/event", "{\"id\":\"plex:11\",\"title\":\"So What\",\"positionMs\":30000,\"durationMs\":300000,\"state\":\"playing\"}");
        assertEquals(1, r.getInt("reports"));
        assertEquals("plex:11", api.logged.get(0).getString("assetId"));
        assertEquals(30_000, TestCore.get(core, "/media/status").getLong("lastReportAtMs"));
        api.down = true;
        now = 45_000;
        post("/media/event", "{\"id\":\"plex:11\",\"title\":\"So What\",\"positionMs\":45000,\"durationMs\":300000,\"state\":\"playing\"}");
        assertEquals("no connection", TestCore.get(core, "/media/status").getString("lastError"));
        api.down = false;
        api.logStatus = 400;
        now = 60_000;
        post("/media/event", "{\"id\":\"plex:11\",\"title\":\"So What\",\"positionMs\":60000,\"durationMs\":300000,\"state\":\"playing\"}");
        JSONObject status = TestCore.get(core, "/media/status");
        assertEquals("play/log answered 400", status.getString("lastError"));
        assertFalse("what was played is not in the status", status.toString().contains("So What"));
        assertEquals(400, post("/media/event", "{\"title\":\"x\"}").getInt("_status"));
    }

    @Test public void aNowPlayingLinkOpensThePlayerScreenOnACheckedTarget() throws Exception {
        List<String> opened = new ArrayList<>();
        MediaServiceCapability other = new MediaServiceCapability(api, () -> now, new MediaServiceCapability.Launcher() {
            @Override public void play(String mediaId) { fail("not a play"); }
            @Override public void nowPlaying(String target) { opened.add(target); }
        });
        net.kckern.daylight.core.CoreRuntime second = TestCore.create(tmp.newFolder());
        second.add(other);
        second.prepare(new JSONObject());
        second.settings().set(Backend.BASE_URL, "https://kiosk.example");
        LinkHandler link = null;
        for (LinkHandler h : second.services().all(LinkHandler.class)) if ("media".equals(h.kind())) link = h;
        link.handle("now-playing", Collections.<String, String>emptyMap());
        link.handle("now-playing", Collections.singletonMap("target", "local"));
        link.handle("now-playing", Collections.singletonMap("target", "office-tv"));
        assertEquals(Arrays.asList("", "local", "office-tv"), opened);
        for (String bad : new String[] { "Office", "../x", "https://evil.example" }) {
            try { link.handle("now-playing", Collections.singletonMap("target", bad)); fail("accepted " + bad); }
            catch (IllegalArgumentException expected) { }
        }
        other.stop();
    }

    /** A library page by link: media/open?kind=&id= and its alias media/<kind>/<id>; anything else is refused. */
    @Test public void anOpenLinkOpensALibraryPage() throws Exception {
        List<String> opened = new ArrayList<>();
        MediaServiceCapability other = new MediaServiceCapability(api, () -> now, new MediaServiceCapability.Launcher() {
            @Override public void play(String mediaId) { fail("not a play"); }
            @Override public void browse(String mediaId, String kind, String title) { opened.add(kind + " " + mediaId); }
        });
        net.kckern.daylight.core.CoreRuntime second = TestCore.create(tmp.newFolder());
        second.add(other);
        second.prepare(new JSONObject());
        second.settings().set(Backend.BASE_URL, "https://kiosk.example");
        LinkHandler link = null;
        for (LinkHandler h : second.services().all(LinkHandler.class)) if ("media".equals(h.kind())) link = h;
        java.util.Map<String, String> q = new java.util.HashMap<>();
        q.put("kind", "playlist");
        q.put("id", "plex:758161");
        link.handle("open", q);
        link.handle("album/plex:731396", Collections.<String, String>emptyMap());
        assertEquals(Arrays.asList("playlist c:plex:758161", "album c:plex:731396"), opened);
        for (String bad : new String[] { "movie/plex:1", "album/https://evil.example", "open" }) {
            try { link.handle(bad, Collections.<String, String>emptyMap()); fail("accepted " + bad); }
            catch (IllegalArgumentException expected) { }
        }
        other.stop();
    }

    /** The screen ops reach ScreenRemote; a refused command kind is a 400, not a send. */
    @Test public void theScreenOpsAnswerThroughThePort() throws Exception {
        List<String> sent = new ArrayList<>();
        cap.screens = new ScreenRemote(new net.kckern.daylight.core.backend.Http() {
            @Override public Reply get(String url) {
                sent.add("GET " + url);
                return url.endsWith("/config") ? new Reply(200, "{\"devices\":{\"office-tv\":{\"fleet\":true,\"name\":\"Office\"}}}")
                        : new Reply(204, "");
            }
            @Override public Reply postJson(String url, String json) { sent.add("POST " + url); return new Reply(200, "{\"ok\":true}"); }
            @Override public Reply postFile(String url, String type, java.io.File f, Map<String, String> h) { throw new AssertionError(); }
        }, path -> "https://kiosk.example" + path, () -> "Phone");
        assertEquals("Office", cap.call(new JSONObject().put("op", "screens")).body.getJSONArray("items").getJSONObject(0).getString("name"));
        assertEquals(204, cap.call(new JSONObject().put("op", "screen-session").put("device", "office-tv")).body.getInt("status"));
        MediaServiceCapability.Outcome play = cap.call(new JSONObject().put("op", "screen-command").put("device", "office-tv")
                .put("command", "transport").put("action", "play"));
        assertTrue(play.body.getBoolean("accepted"));
        // The shape the installed player sends (ScreenCommands): op is the port's, queueOp the queue's.
        MediaServiceCapability.Outcome clear = cap.call(new JSONObject().put("op", "screen-command").put("device", "office-tv")
                .put("command", "queue").put("queueOp", "clear"));
        assertEquals(200, clear.status);
        assertTrue(clear.body.getBoolean("accepted"));
        assertEquals(400, cap.call(new JSONObject().put("op", "screen-command").put("device", "office-tv").put("command", "system")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "screen-session").put("device", "../x")).status);
        // device config, the household screen list (browsers open as screens), session, play, clear.
        assertEquals(5, sent.size());
        assertTrue(sent.get(1), sent.get(1).endsWith("/api/v1/media/screens"));
        assertTrue(sent.get(4), sent.get(4).endsWith("/session/queue/clear"));
    }

    @Test public void aKeyedMediaLinkStartsThePlayerWithAContentIdAndNothingElse() throws Exception {
        JSONObject r = mediaLink().handle("play", Collections.singletonMap("id", "plex:11"));
        assertTrue(r.getBoolean("ok"));
        assertEquals("none", r.getString("effect"));
        assertEquals(Collections.singletonList("p:plex:11"), launched);
        for (String bad : new String[] { "https://evil.example/a.mp3", "", "plex:../x", "root", "plex:11|plex:10", "plex:10/shuffle" }) {
            try { mediaLink().handle("play", Collections.singletonMap("id", bad)); fail("accepted " + bad); }
            catch (IllegalArgumentException expected) { }
        }
        try { mediaLink().handle("stop", Collections.singletonMap("id", "plex:11")); fail(); } catch (IllegalArgumentException expected) { }
        try { mediaLink().handle("play", Collections.<String, String>emptyMap()); fail(); } catch (IllegalArgumentException expected) { }
        Map<String, String> withUrl = new HashMap<>();
        withUrl.put("id", "plex:12");
        withUrl.put("url", "https://evil.example/a.mp3");
        mediaLink().handle("play", withUrl);
        assertEquals("only the id is read", "p:plex:12", launched.get(1));
        assertEquals(2, launched.size());
    }

    // ── a tap with no window: the play service asks for an action ─────────────

    private void provideActions(final Map<String, String> media) {
        core.services().provide(net.kckern.daylight.core.spi.ActionList.class, new net.kckern.daylight.core.spi.ActionList() {
            @Override public org.json.JSONArray actions() { return new org.json.JSONArray(); }
            @Override public String mediaContentId(String actionId) { return media.get(actionId); }
        });
    }

    /** The service hands over an action id; the answer is the media id of that action's configured content. */
    @Test public void thePlayServiceGetsTheMediaIdOfAConfiguredMediaActionByItsId() throws Exception {
        Map<String, String> media = new HashMap<>();
        media.put("radio", "plex:12345");
        provideActions(media);
        JSONObject r = cap.call(new JSONObject().put("op", "action").put("action", "radio")).body;
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertEquals("p:plex:12345", r.getString("mediaId"));
    }

    @Test public void anActionThatIsNotAMediaActionOrIsUnknownPlaysNothing() throws Exception {
        Map<String, String> media = new HashMap<>();
        media.put("bad", "https://evil.example/x.mp3");
        provideActions(media);
        assertEquals(404, cap.call(new JSONObject().put("op", "action").put("action", "feed")).status);
        assertEquals("content that is not a content id is refused", 404,
                cap.call(new JSONObject().put("op", "action").put("action", "bad")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "action").put("action", "plex:12345")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "action")).status);
    }

    @Test public void withNoActionsInTheBuildAnActionPlaysNothing() throws Exception {
        assertEquals(404, cap.call(new JSONObject().put("op", "action").put("action", "radio")).status);
    }

    // ── pinning media at a page's request ─────────────────────────────────────

    private final List<String> pinnedHere = new ArrayList<>();

    private volatile boolean shortcutsCan;
    private volatile String shortcutsAnswer;
    private boolean shortcutsProvided;

    /** The registry keeps the first provider; later calls change what that one answers. */
    private void provideShortcuts(boolean can, String answerJson) {
        shortcutsCan = can;
        shortcutsAnswer = answerJson;
        if (shortcutsProvided) return;
        shortcutsProvided = true;
        core.services().provide(net.kckern.daylight.core.spi.ShortcutPinner.class, new net.kckern.daylight.core.spi.ShortcutPinner() {
            @Override public boolean canPin() { return shortcutsCan; }
            @Override public JSONObject pinMedia(String contentId, String label) throws Exception {
                pinnedHere.add(contentId + " " + label);
                return new JSONObject(shortcutsAnswer);
            }
        });
    }

    private net.kckern.daylight.core.spi.MediaPinner pinner() {
        net.kckern.daylight.core.spi.MediaPinner p = core.services().find(net.kckern.daylight.core.spi.MediaPinner.class);
        assertNotNull("media-service provides the pinner", p);
        return p;
    }

    @Test public void aCheckedRequestIsHandedToTheShortcutsWithItsLabelTrimmed() throws Exception {
        provideShortcuts(true, "{\"accepted\":true}");
        JSONObject r = pinner().pin("plex:12345", "  Morning music ");
        assertTrue(r.toString(), r.getBoolean("accepted"));
        assertEquals(Collections.singletonList("plex:12345 Morning music"), pinnedHere);
        assertTrue(pinner().canPin());
    }

    @Test public void aBadContentIdOrLabelIsRefusedAndNothingIsPinned() throws Exception {
        provideShortcuts(true, "{\"accepted\":true}");
        assertEquals("invalid_content_id", pinner().pin("https://evil.example/x", "Label").getString("reason"));
        assertEquals("invalid_content_id", pinner().pin("plex:../x", "Label").getString("reason"));
        assertEquals("invalid_content_id", pinner().pin("plex:1/shuffle", "Label").getString("reason"));
        assertEquals("invalid_label", pinner().pin("plex:1", "‮evil").getString("reason"));
        assertEquals("invalid_label", pinner().pin("plex:1", "").getString("reason"));
        assertFalse(pinner().pin("plex:1", null).getBoolean("accepted"));
        assertTrue(pinnedHere.isEmpty());
    }

    @Test public void withoutShortcutsOrALauncherThatPinsNothingCanBePinned() throws Exception {
        assertFalse(pinner().canPin());
        JSONObject r = pinner().pin("plex:1", "Radio");
        assertFalse(r.getBoolean("accepted"));
        assertEquals("not_available", r.getString("reason"));
        provideShortcuts(false, "{\"accepted\":true}");
        assertFalse(pinner().canPin());
    }

    /** Whatever the shortcuts answer, only accepted and a reason go back toward the page. */
    @Test public void theAnswerHoldsAcceptedAndAReasonAndNothingElse() throws Exception {
        provideShortcuts(true, "{\"accepted\":false,\"reason\":\"launcher_refused\",\"uri\":\"daylight://action/x#k=SECRET\",\"id\":\"media-1\"}");
        JSONObject r = pinner().pin("plex:1", "Radio");
        assertEquals(2, r.length());
        assertFalse(r.getBoolean("accepted"));
        assertEquals("launcher_refused", r.getString("reason"));
        provideShortcuts(true, "{\"accepted\":true,\"uri\":\"daylight://action/x#k=SECRET\"}");
        assertEquals("{\"accepted\":true}", pinner().pin("plex:1", "Radio").toString());
    }

    // ── search (a car's voice search) ─────────────────────────────────────────

    private static final String RESULTS = "{\"items\":["
            + "{\"id\":\"plex:100\",\"title\":\"Kind of Blue\",\"itemType\":\"container\",\"thumbnail\":\"/api/v1/display/plex/100\"},"
            + "{\"id\":\"plex:101\",\"title\":\"So What\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/plex/101\",\"metadata\":{\"artist\":\"Miles Davis\"}}"
            + "]}";

    private JSONObject search(String query) throws Exception {
        return cap.call(new JSONObject().put("op", "search").put("query", query)).body;
    }

    @Test public void aSearchAsksTheBackendAndAnswersWithBrowseEntriesAndTheBestToPlay() throws Exception {
        api.responses.put("search miles 50", RESULTS);
        JSONObject r = search("miles");
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertEquals("c:plex:100", r.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("p:plex:101", r.getJSONArray("items").getJSONObject(1).getString("id"));
        assertEquals("the first result plays; a container plays from its first item", "p:plex:100", r.getString("best"));
    }

    @Test public void theQueryIsCutTo200CharactersAndIsNeverNoted() throws Exception {
        StringBuilder longQuery = new StringBuilder();
        for (int i = 0; i < 300; i++) longQuery.append('a');
        String cut = longQuery.substring(0, 200);
        api.responses.put("search " + cut + " 50", RESULTS);
        assertTrue(search(longQuery.toString()).getBoolean("ok"));
        api.responses.put("search secret words 50", RESULTS);
        search("secret\nwords");
        assertTrue(api.calls.contains("search secret words 50"));
        for (String n : ((net.kckern.daylight.core.testing.FakeShell) core.shell()).notes) assertFalse(n, n.contains("secret"));
    }

    @Test public void anEmptyQueryAnswersTheRecentList() throws Exception {
        api.responses.put("recent 30", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"So What\",\"type\":\"track\"}]}");
        JSONObject r = search("  ");
        assertEquals("p:plex:11", r.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("p:plex:11", r.getString("best"));
        assertFalse(api.calls.toString().contains("search"));
    }

    @Test public void theAnswerIsBoundedByThePageSizeAndASearchWithNoResultHasNoBest() throws Exception {
        core.settings().set("media.pageSize", 10);
        StringBuilder many = new StringBuilder("{\"items\":[");
        for (int i = 0; i < 40; i++) many.append(i == 0 ? "" : ",").append("{\"id\":\"plex:").append(i).append("\",\"title\":\"T\",\"itemType\":\"container\"}");
        api.responses.put("search x 10", many.append("]}").toString());
        assertEquals(10, search("x").getJSONArray("items").length());
        api.responses.put("search none 10", "{\"items\":[]}");
        JSONObject r = search("none");
        assertEquals(0, r.getJSONArray("items").length());
        assertFalse(r.has("best"));
    }

    @Test public void aBackendThatCannotSearchIsAFailureNotAnEmptyAnswer() throws Exception {
        assertEquals(404, cap.call(new JSONObject().put("op", "search").put("query", "x")).status);
        api.down = true;
        assertEquals(502, cap.call(new JSONObject().put("op", "search").put("query", "y")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "search").put("query", 5)).status);
    }

    @Test public void resolveAnswersWithTracksAndWhereToStart() throws Exception {
        api.responses.put("queue plex:10", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/11\",\"duration\":100}]}");
        JSONObject r = post("/media/resolve", "{\"ids\":[\"c:plex:10\"]}");
        assertEquals("https://kiosk.example/s/11", r.getJSONArray("tracks").getJSONObject(0).getString("url"));
        assertEquals(0, r.getInt("startIndex"));
        assertEquals(400, post("/media/resolve", "{\"ids\":[]}").getInt("_status"));
        assertEquals(400, post("/media/resolve", "{\"ids\":[\"https://evil.example/a.mp3\"]}").getInt("_status"));
        assertEquals("an id the backend does not have", 404, post("/media/resolve", "{\"ids\":[\"p:plex:404\"]}").getInt("_status"));
    }

    @Test public void onlyTheSelectedPlayResponseSuppressesItsServerResume() throws Exception {
        String proxied = "/api/v1/proxy/plex/stream/99?session=fixture";
        String signed = "/s/11?offset=7&signature=fixture%2Bvalue";
        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"mediaType\":\"audio\",\"mediaUrl\":\"" + proxied
                + "&offset=30\",\"duration\":100,\"resumable\":true,\"resume_position\":30}");
        api.responses.put("play plex:99?resume=false",
                "{\"id\":\"plex:99\",\"mediaType\":\"audio\",\"mediaUrl\":\"" + proxied + "\"}");
        api.responses.put("play plex:11", "{\"id\":\"plex:11\",\"mediaType\":\"audio\",\"mediaUrl\":\"" + signed + "\"}");
        api.responses.put("queue plex:20", "{\"items\":[]}");

        JSONObject saved = post("/media/resolve", "{\"ids\":[\"p:plex:99\"]}");
        // The phone seeks itself: the server-side offset is dropped, the position kept.
        assertEquals("https://kiosk.example" + proxied, saved.getJSONArray("tracks").getJSONObject(0).getString("url"));
        assertEquals(30_000, saved.getLong("startPositionMs"));

        JSONObject explicit = post("/media/resolve",
                "{\"ids\":[\"p:plex:11\",\"p:plex:99\"],\"startIndex\":1,\"explicitPosition\":true}");
        assertEquals("https://kiosk.example" + signed, explicit.getJSONArray("tracks").getJSONObject(0).getString("url"));
        assertEquals("https://kiosk.example" + proxied, explicit.getJSONArray("tracks").getJSONObject(1).getString("url"));
        assertTrue(explicit.getBoolean("selectionResolved"));

        JSONObject explicitDefault = post("/media/resolve",
                "{\"ids\":[\"p:plex:99\"],\"explicitPosition\":true}");
        assertTrue(explicitDefault.getBoolean("selectionResolved"));
        assertEquals("https://kiosk.example" + proxied,
                explicitDefault.getJSONArray("tracks").getJSONObject(0).getString("url"));

        JSONObject fallback = post("/media/resolve",
                "{\"ids\":[\"c:plex:20\",\"p:plex:99\"],\"startIndex\":0,\"explicitPosition\":true}");
        assertEquals("https://kiosk.example" + proxied,
                fallback.getJSONArray("tracks").getJSONObject(0).getString("url"));
        assertFalse(fallback.getBoolean("selectionResolved"));
    }

    @Test public void daylightListsUseTheSameQueueForWidgetAndCarPlayback() throws Exception {
        api.responses.put("audioSources", "{\"items\":[{\"id\":\"program:\",\"title\":\"Programs\"}]}");
        api.responses.put("audioLists program: 0", new JSONObject().put("nextCursor", 4)
                .put("items", new org.json.JSONArray().put(new JSONObject()
                        .put("id", "program:music-queue").put("title", "Music Queue"))).toString());
        api.responses.put("queue program:music-queue", new JSONObject().put("items",
                new org.json.JSONArray().put(new JSONObject().put("id", "files:episode")
                        .put("title", "Episode").put("mediaType", "audio")
                        .put("mediaUrl", "/api/v1/proxy/media/stream/episode?stream=audio"))).toString());

        JSONObject picker = cap.call(new JSONObject().put("op", "playlists").put("source", "program:")).body;
        String list = picker.getJSONArray("items").getJSONObject(0).getString("contentId");
        assertEquals("program:music-queue", list);
        assertEquals(4, picker.getInt("nextCursor"));

        assertEquals("s:0|program:", browse("c:audio-lists:", 0, 50)
                .getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("s:4|program:", browse("s:0|program:", 0, 50)
                .getJSONArray("items").getJSONObject(1).getString("id"));
        String leaf = browse("a:0|" + list, 0, 50).getJSONArray("items").getJSONObject(0).getString("id");
        assertEquals("p:files:episode|program:music-queue", leaf);

        JSONObject widget = cap.call(new JSONObject().put("op", "resolve")
                .put("ids", new org.json.JSONArray().put("c:" + list))).body;
        JSONObject car = cap.call(new JSONObject().put("op", "resolve")
                .put("ids", new org.json.JSONArray().put(leaf))).body;
        assertTrue(widget.getBoolean("ok"));
        assertTrue(car.getBoolean("ok"));
        assertEquals(widget.getJSONArray("tracks").toString(), car.getJSONArray("tracks").toString());
    }

    @Test public void playlistPickerConsumesProviderNeutralPages() throws Exception {
        api.responses.put("audioLists library:mixes 0",
                new JSONObject().put("nextCursor", 4).put("items", new org.json.JSONArray()
                        .put(new JSONObject().put("id", "library:11").put("title", "Mix")
                                .put("thumbnail", "/api/v1/display/library/11"))).toString());
        api.responses.put("audioLists library:mixes 4",
                new JSONObject().put("items", new org.json.JSONArray()
                        .put(new JSONObject().put("id", "library:12").put("title", "Other"))).toString());
        JSONObject request = new JSONObject().put("op", "playlists").put("source", "library:mixes");
        JSONObject first = cap.call(request).body;
        assertTrue(first.getBoolean("ok"));
        assertEquals("library:11", first.getJSONArray("items").getJSONObject(0).getString("contentId"));
        JSONObject next = cap.call(request.put("cursor", first.getInt("nextCursor"))).body;
        assertEquals("library:12", next.getJSONArray("items").getJSONObject(0).getString("contentId"));
        assertFalse(next.has("nextCursor"));
    }

    @Test public void theInstalledServiceAsksOverThePortAndGetsTheSameAnswers() throws Exception {
        PayloadPort port = PayloadPort.named(MediaServiceCapability.PORT);
        assertFalse(port.ready());
        cap.start();
        assertTrue(port.ready());
        JSONObject root = new JSONObject(port.call("{\"op\":\"browse\",\"parent\":\"root\",\"page\":0,\"pageSize\":50}", 0));
        assertTrue(root.getBoolean("ok"));
        assertEquals("recent", root.getJSONArray("items").getJSONObject(0).getString("id"));

        api.responses.put("queue plex:10", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/11\",\"duration\":100}]}");
        JSONObject resolved = new JSONObject(port.call("{\"op\":\"resolve\",\"ids\":[\"c:plex:10\"]}", 0));
        assertEquals("plex:11", resolved.getJSONArray("tracks").getJSONObject(0).getString("id"));

        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/99\"}");
        JSONObject selected = new JSONObject(port.call(
                "{\"op\":\"resolve\",\"ids\":[\"c:plex:10\",\"p:plex:99\"],\"startIndex\":1}", 0));
        assertEquals(1, selected.getInt("startIndex"));
        assertEquals("plex:99", selected.getJSONArray("tracks").getJSONObject(1).getString("id"));
        assertTrue(selected.getBoolean("selectionResolved"));

        api.responses.put("queue plex:20", "{\"items\":[]}");
        JSONObject emptySelection = new JSONObject(port.call(
                "{\"op\":\"resolve\",\"ids\":[\"c:plex:20\",\"p:plex:99\"],\"startIndex\":0}", 0));
        assertEquals(0, emptySelection.getInt("startIndex"));
        assertEquals("plex:99", emptySelection.getJSONArray("tracks").getJSONObject(0).getString("id"));
        assertFalse(emptySelection.getBoolean("selectionResolved"));

        JSONObject refused = new JSONObject(port.call("{\"op\":\"resolve\",\"ids\":[\"x\"]}", 0));
        assertFalse(refused.getBoolean("ok"));
        assertEquals("bad_request", refused.getString("error"));
        assertFalse(new JSONObject(port.call("{\"op\":\"erase\"}", 0)).getBoolean("ok"));
        assertFalse(new JSONObject(port.call("not json", 0)).getBoolean("ok"));

        now = 30_000;
        JSONObject event = new JSONObject(port.call("{\"op\":\"event\",\"id\":\"plex:11\",\"title\":\"One\",\"positionMs\":30000,\"durationMs\":300000,\"state\":\"playing\"}", 0));
        assertEquals(1, event.getInt("reports"));
        long deadline = System.currentTimeMillis() + 5000;
        while (api.logged.isEmpty() && System.currentTimeMillis() < deadline) Thread.sleep(10);
        assertEquals("the report is sent off the caller's thread", 1, api.logged.size());
    }

    @Test public void startTakesAWorkerAndThePortAndStopGivesBothBack() throws Exception {
        CoreRuntime real = TestCore.createWithContext(tmp.newFolder(), new FakeContext(tmp.newFolder()));
        MediaServiceCapability started = new MediaServiceCapability();
        real.add(started);
        real.prepare(new JSONObject());
        PayloadPort port = PayloadPort.named(MediaServiceCapability.PORT);
        assertFalse(port.ready());
        assertEquals(0, FakeContext.liveThreads(MediaServiceCapability.WORKER));
        started.start();
        try {
            assertTrue(port.ready());
            // The worker thread exists from its first job.
            port.call("{\"op\":\"event\",\"id\":\"plex:11\",\"title\":\"\",\"positionMs\":30000,\"durationMs\":300000,\"state\":\"playing\"}", 0);
            long deadline = System.currentTimeMillis() + 5000;
            while (FakeContext.liveThreads(MediaServiceCapability.WORKER) == 0 && System.currentTimeMillis() < deadline) Thread.sleep(10);
            assertEquals(1, FakeContext.liveThreads(MediaServiceCapability.WORKER));
        } finally {
            started.stop();
        }
        assertFalse(port.ready());
        long deadline = System.currentTimeMillis() + 5000;
        while (FakeContext.liveThreads(MediaServiceCapability.WORKER) > 0 && System.currentTimeMillis() < deadline) Thread.sleep(10);
        assertEquals(0, FakeContext.liveThreads(MediaServiceCapability.WORKER));
        started.stop();
    }

    @Test public void aStoppedPayloadDoesNotTakeThePortFromItsSuccessor() throws Exception {
        cap.start();
        MediaServiceCapability next = new MediaServiceCapability(api, () -> now, launched::add);
        CoreRuntime other = TestCore.create(tmp.newFolder());
        other.add(next);
        other.prepare(new JSONObject());
        next.start();
        cap.stop();
        assertTrue("the successor's handler is still attached", PayloadPort.named(MediaServiceCapability.PORT).ready());
        next.stop();
        assertFalse(PayloadPort.named(MediaServiceCapability.PORT).ready());
    }

    @Test public void aBadTabSettingIsAProblemInTheStatusAndStartStillRuns() throws Exception {
        assertEquals(0, TestCore.get(core, "/media/status").getJSONArray("problems").length());
        try { core.settings().set("media.roots", "Music=albums"); fail("the rule lets a bad value through"); }
        catch (RuntimeException expected) { assertTrue(expected.getMessage().contains("setting 'media.roots' must give each tab")); }
        try { core.settings().set("media.recentLimit", 0); fail(); } catch (RuntimeException expected) { }
        try { core.settings().set("media.pageSize", 5000); fail(); } catch (RuntimeException expected) { }
        cap.start();
    }

    @Test public void withNoBackendConfiguredTheStatusSaysSoAndBrowseFails() throws Exception {
        core.settings().set(Backend.BASE_URL, "");
        assertEquals("the household site is not set", TestCore.get(core, "/media/status").getJSONArray("problems").getString(0));
    }

    @Test public void withNoAndroidContextAMediaLinkSaysItIsNotAvailable() throws Exception {
        CoreRuntime bare = TestCore.create(tmp.newFolder());
        MediaServiceCapability plain = new MediaServiceCapability();
        bare.add(plain);
        bare.prepare(new JSONObject());
        LinkHandler link = null;
        for (LinkHandler h : bare.services().all(LinkHandler.class)) if ("media".equals(h.kind())) link = h;
        JSONObject r = link.handle("play", Collections.singletonMap("id", "plex:11"));
        assertEquals("toast", r.getString("effect"));
    }

    // ── the pins of the controllers that may connect ─────────────────────────

    @Test public void noControllerIsPinnedUnlessTheDeviceSaysSo() {
        assertEquals("", core.settings().get("media.controllerPins"));
        try {
            core.settings().set("media.controllerPins", "com.example.app=notahash");
            fail("accepted a pin that is not a digest");
        } catch (RuntimeException expected) { }
    }

    @Test public void thePinsAreHandedToTheInstalledServiceAtStartAndWhenTheyChange() throws Exception {
        final List<String> written = new ArrayList<>();
        cap.pinCache = written::add;
        cap.start();
        assertEquals("[{}]", written.toString());
        String cert = "ab".repeat(32);
        core.settings().set("media.controllerPins", "com.example.car=" + cert);
        assertEquals(2, written.size());
        assertEquals(cert, new JSONObject(written.get(1)).getString("com.example.car"));
    }

    @Test public void trackLevelsAndLyricsPassThroughAndNoneIsNotAnError() throws Exception {
        api.responses.put("levels plex:7 64", "{\"samples\":[0.5,1],\"quality\":{\"codec\":\"flac\"}}");
        JSONObject levels = cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:7").put("samples", 64)).body;
        assertEquals("flac", levels.getJSONObject("levels").getJSONObject("quality").getString("codec"));
        api.responses.put("lyrics plex:7", "none");
        assertTrue(cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:7")).body.getBoolean("none"));
        // An older backend without the route answers 404: the same as none.
        assertTrue(cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:8")).body.getBoolean("none"));
        assertEquals(400, cap.call(new JSONObject().put("op", "track-lyrics").put("id", "../etc")).status);
        // samples are clamped to 16..400
        cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:9").put("samples", 5000));
        assertTrue(api.calls.contains("levels plex:9 400"));
    }

    @Test public void trackDetailIsAnsweredFromMemoryAfterTheFirstAsk() throws Exception {
        api.responses.put("levels plex:7 96", "{\"samples\":[0.5,1],\"quality\":{\"codec\":\"flac\"}}");
        JSONObject first = cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:7").put("samples", 96)).body;
        assertFalse(first.has("cached"));
        JSONObject again = cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:7").put("samples", 96)).body;
        assertTrue(again.getBoolean("cached"));
        assertEquals("flac", again.getJSONObject("levels").getJSONObject("quality").getString("codec"));
        assertEquals(1, api.calls.stream().filter("levels plex:7 96"::equals).count());
        // Another sample count is another question.
        cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:7").put("samples", 16));
        assertTrue(api.calls.contains("levels plex:7 16"));
        // No lyrics is an answer, kept too (a 404 from an older backend as well).
        api.responses.put("lyrics plex:7", "none");
        cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:7"));
        JSONObject none = cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:7")).body;
        assertTrue(none.getBoolean("none"));
        assertTrue(none.getBoolean("cached"));
        assertEquals(1, api.calls.stream().filter("lyrics plex:7"::equals).count());
        cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:8"));
        assertTrue(cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:8")).body.getBoolean("cached"));
        // After an hour it is asked again.
        now = DetailCache.TTL_MS + 1;
        assertFalse(cap.call(new JSONObject().put("op", "track-levels").put("id", "plex:7").put("samples", 96)).body.has("cached"));
        assertEquals(2, api.calls.stream().filter("levels plex:7 96"::equals).count());
    }

    @Test public void aFailedDetailIsNotKept() throws Exception {
        api.down = true;
        try { assertNotEquals(200, cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:5")).status); }
        catch (Exception unreachable) { /* the same: nothing answered */ }
        api.down = false;
        api.responses.put("lyrics plex:5", "{\"lines\":[]}");
        JSONObject now = cap.call(new JSONObject().put("op", "track-lyrics").put("id", "plex:5")).body;
        assertFalse(now.has("cached"));
        assertTrue(now.has("lyrics"));
    }

    /** Chapters pass through; none and an older backend are none; without home, the ones seen this session answer. */
    @Test public void trackChaptersPassThroughAndAnswerOfflineFromWhatWasSeen() throws Exception {
        api.responses.put("chapters plex:731397", "{\"chapters\":[{\"startMs\":0,\"endMs\":1000,\"title\":\"Chapter 1\"},"
                + "{\"startMs\":1000,\"endMs\":2000,\"title\":\"Chapter 2\"}],\"durationMs\":2000,\"provider\":\"audiobookshelf\"}");
        JSONObject got = cap.call(new JSONObject().put("op", "track-chapters").put("id", "plex:731397")).body;
        assertEquals(2, got.getJSONObject("chapters").getJSONArray("chapters").length());
        api.responses.put("chapters plex:1", "none");
        assertTrue(cap.call(new JSONObject().put("op", "track-chapters").put("id", "plex:1")).body.getBoolean("none"));
        assertTrue(cap.call(new JSONObject().put("op", "track-chapters").put("id", "plex:2")).body.getBoolean("none")); // 404
        assertEquals(400, cap.call(new JSONObject().put("op", "track-chapters").put("id", "../x")).status);
        api.down = true;
        JSONObject offline = cap.call(new JSONObject().put("op", "track-chapters").put("id", "plex:731397")).body;
        assertEquals("audiobookshelf", offline.getJSONObject("chapters").getString("provider"));
        assertTrue(cap.call(new JSONObject().put("op", "track-chapters").put("id", "plex:3")).body.getBoolean("none"));
    }

    /** Continue listening: long audio started and not finished, newest first; songs, video and finished items stay out. */
    @Test public void continueListsLongAudioInProgress() throws Exception {
        api.responses.put("recent 50", "{\"items\":["
                + "{\"contentId\":\"plex:727120\",\"title\":\"A book\",\"type\":\"track\",\"playhead\":178,\"duration\":17800,\"parentTitle\":\"The book\"},"
                + "{\"contentId\":\"plex:352337\",\"title\":\"A song\",\"type\":\"track\",\"playhead\":24,\"duration\":64},"
                + "{\"contentId\":\"plex:775444\",\"title\":\"A film\",\"type\":\"movie\",\"playhead\":62,\"duration\":5636},"
                + "{\"contentId\":\"plex:377395\",\"title\":\"A lecture\",\"type\":\"track\",\"playhead\":4600,\"duration\":4636},"
                + "{\"contentId\":\"plex:1\",\"title\":\"Barely begun\",\"type\":\"track\",\"playhead\":5,\"duration\":4000},"
                + "{\"contentId\":\"plex:2\",\"title\":\"A talk\",\"type\":\"track\",\"playhead\":900,\"duration\":3000},"
                + "{\"contentId\":\"plex:727120\",\"title\":\"A book\",\"type\":\"track\",\"playhead\":10,\"duration\":17800}]}");
        JSONObject reply = cap.call(new JSONObject().put("op", "continue")).body;
        org.json.JSONArray items = reply.getJSONArray("items");
        assertEquals(2, items.length());
        assertEquals("plex:727120", items.getJSONObject(0).getString("contentId"));
        assertEquals("p:plex:727120", items.getJSONObject(0).getString("id"));
        assertEquals(178, items.getJSONObject(0).getLong("playhead"));
        assertEquals("The book", items.getJSONObject(0).getString("subtitle"));
        assertEquals("plex:2", items.getJSONObject(1).getString("contentId"));
    }

    /** The car's Continue tab: books and talks in progress, then the lists played lately. */
    @Test public void continueTabHoldsProgressThenRecentLists() throws Exception {
        assertNull(BrowseTree.rootsProblem("Drive=drive:;Continue=continue;Recent=recent"));
        api.responses.put("recent 50", "{\"items\":[{\"contentId\":\"plex:727120\",\"title\":\"A book\",\"type\":\"track\",\"playhead\":178,\"duration\":17800}]}");
        org.json.JSONArray lists = new org.json.JSONArray()
                .put(new JSONObject().put("contentId", "plex:900").put("title", "80s radio"))
                .put(new JSONObject().put("contentId", "plex:900").put("title", "80s radio (again)"));
        java.util.List<MediaNode> nodes = BrowseTree.continueNodes(BrowseTree.continueItems(api.recent(50), null, 8), lists);
        assertEquals(2, nodes.size());
        assertEquals("p:plex:727120", nodes.get(0).toJson().getString("id"));
        assertTrue(nodes.get(0).toJson().getString("subtitle").startsWith("4 h 54 min left"));   // 17622 s, to the nearest minute
        assertEquals("c:plex:900", nodes.get(1).toJson().getString("id"));
        assertTrue(nodes.get(1).toJson().getBoolean("playable"));
    }

    @Test public void recentListsKeepTheNewestFirstOnce() throws Exception {
        java.io.File dir = java.nio.file.Files.createTempDirectory("rl").toFile();
        RecentLists lists = new RecentLists(new java.io.File(dir, "recent-lists.json"));
        lists.record("plex:1", "One", null, 1);
        lists.record("plex:2", "Two", "https://x/a.jpg", 2);
        lists.record("plex:1", "One", null, 3);
        assertEquals(2, lists.list().length());
        assertEquals("plex:1", lists.list().getJSONObject(0).getString("contentId"));
        for (int i = 0; i < 20; i++) lists.record("plex:" + (10 + i), "L" + i, null, 10 + i);
        assertEquals(RecentLists.MAX, lists.list().length());
        lists.record("../etc", "bad", null, 99);
        assertEquals("plex:29", lists.list().getJSONObject(0).getString("contentId"));
    }

    private static String continueAnswer(int review, String... rows) {
        StringBuilder b = new StringBuilder("{\"items\":[");
        for (int i = 0; i < rows.length; i++) b.append(i == 0 ? "" : ",").append(rows[i]);
        return b.append("],\"reviewCount\":").append(review).append(",\"minListenedMin\":5}").toString();
    }

    /** §13: home's one answer, one row per book: the book to act on, the part to resume, the part's place in the book. */
    @Test public void continueReadsHomesOneAnswerOneRowPerBook() throws Exception {
        api.responses.put("continue 10", continueAnswer(2,
                "{\"contentId\":\"plex:500\",\"playContentId\":\"plex:502\",\"title\":\"Henry VI Part 3\",\"byline\":\"William Shakespeare\","
                        + "\"partTitle\":\"War and a Weakening King\",\"partIndex\":2,\"partCount\":5,\"playhead\":600,\"duration\":1500,"
                        + "\"remainingSec\":5400,\"listenedSec\":900,\"legacy\":false}",
                "{\"contentId\":\"plex:600\",\"playContentId\":\"plex:600\",\"title\":\"Snakes\",\"byline\":null,"
                        + "\"playhead\":300,\"duration\":3000,\"remainingSec\":2700,\"legacy\":true}"));
        JSONObject reply = cap.call(new JSONObject().put("op", "continue").put("limit", 6)).body;
        org.json.JSONArray items = reply.getJSONArray("items");
        assertEquals(2, reply.getInt("reviewCount"));
        assertEquals(2, items.length());
        JSONObject book = items.getJSONObject(0);
        assertEquals("plex:500", book.getString("contentId"));
        assertEquals("p:plex:502", book.getString("id"));
        assertEquals("Henry VI Part 3", book.getString("title"));
        assertEquals("William Shakespeare", book.getString("subtitle"));
        assertEquals("Part 2 of 5 · 1 h 30 min left", BrowseTree.continueLine(book));
        assertTrue(items.getJSONObject(1).getBoolean("legacy"));
        assertEquals("45 min left", BrowseTree.continueLine(items.getJSONObject(1)));
    }

    /** A home older than the route: the old way, from its recent list. */
    @Test public void continueFallsBackToRecentOnAnOlderHome() throws Exception {
        api.responses.put("recent 50", recentWith("plex:1"));
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "continue").put("limit", 6)).body.getJSONArray("items");
        assertEquals(1, items.length());
        assertEquals("plex:1", items.getJSONObject(0).getString("contentId"));
    }

    /** The one-time review of older entries: listed, then kept or cleared one by one or all at once. */
    @Test public void olderEntriesAreReviewedKeptOrCleared() throws Exception {
        api.responses.put("continueReview", continueAnswer(1,
                "{\"contentId\":\"plex:600\",\"playContentId\":\"plex:600\",\"title\":\"Snakes\",\"playhead\":300,\"duration\":3000,\"legacy\":true}"));
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "continue-review")).body.getJSONArray("items");
        assertEquals("Snakes", items.getJSONObject(0).getString("title"));
        assertEquals(200, cap.call(new JSONObject().put("op", "continue-decide").put("contentId", "plex:600").put("decision", "keep")).status);
        assertEquals(200, cap.call(new JSONObject().put("op", "continue-decide").put("all", true).put("decision", "clear")).status);
        assertEquals(java.util.Arrays.asList("plex:600=keep", "*=clear"), api.decisions);
        assertEquals(400, cap.call(new JSONObject().put("op", "continue-decide").put("all", true).put("decision", "keep")).status);
        assertEquals(400, cap.call(new JSONObject().put("op", "continue-decide").put("contentId", "../x").put("decision", "clear")).status);
    }

    @Test public void aKeptBookOpensNowPlayingWithABooksStartingFrame() {
        assertTrue(MediaServiceCapability.longKind("book"));
        assertTrue(MediaServiceCapability.longKind("series"));
        assertTrue(MediaServiceCapability.longKind("talk-speaker"));
        assertFalse(MediaServiceCapability.longKind("album"));
        assertFalse(MediaServiceCapability.longKind("playlist"));
        assertFalse(MediaServiceCapability.longKind(null));
    }

    /** Shakespeare: 660 tracks; the first 500 held 29 of his 36 books. Every page is read. */
    @Test public void anAuthorsBooksAreCountedFromEveryPageOfTracks() throws Exception {
        api.responses.put("info plex:7", new JSONObject().put("id", "plex:7").put("metadata", new JSONObject()).toString());
        org.json.JSONArray first = new org.json.JSONArray(), second = new org.json.JSONArray();
        for (int i = 0; i < 500; i++) first.put(new JSONObject().put("id", "plex:" + (1000 + i)).put("albumId", String.valueOf(100 + i / 20)).put("duration", 60));
        for (int i = 0; i < 160; i++) second.put(new JSONObject().put("id", "plex:" + (2000 + i)).put("albumId", String.valueOf(200 + i / 20)).put("duration", 60));
        api.responses.put("list plex:library/metadata/7/allLeaves 500 0", new JSONObject().put("total", 660).put("items", first).toString());
        api.responses.put("list plex:library/metadata/7/allLeaves 500 500", new JSONObject().put("total", 660).put("items", second).toString());
        api.responses.put("recent 200", "{\"items\":[]}");
        JSONObject about = cap.call(new JSONObject().put("op", "about").put("id", "plex:7").put("books", true)).body.getJSONObject("about");
        assertEquals(25 + 8, about.getInt("children"));
        assertEquals(660 * 60, about.getLong("totalSec"));
    }

    /** A home route that ignores `skip` answers the same page again: counted once, and the paging stops. */
    @Test public void anAuthorsTracksFromARouteThatIgnoresSkipAreCountedOnce() throws Exception {
        api.responses.put("info plex:7", new JSONObject().put("id", "plex:7").put("metadata", new JSONObject()).toString());
        org.json.JSONArray page = new org.json.JSONArray();
        for (int i = 0; i < 500; i++) page.put(new JSONObject().put("id", "plex:" + (1000 + i)).put("albumId", String.valueOf(100 + i / 20)).put("duration", 60));
        String same = new JSONObject().put("items", page).toString();
        for (int skip = 0; skip < 4000; skip += 500) api.responses.put("list plex:library/metadata/7/allLeaves 500 " + skip, same);
        api.responses.put("recent 200", "{\"items\":[]}");
        JSONObject about = cap.call(new JSONObject().put("op", "about").put("id", "plex:7").put("books", true)).body.getJSONObject("about");
        assertEquals(25, about.getInt("children"));
        assertEquals(500 * 60, about.getLong("totalSec"));
    }

    /** The phone's Continue: long audio only (a film's audio and a 79-second item showed there, 2026-11-27). */
    @Test public void continueListeningOnThePhoneIsLongAudioOnly() throws Exception {
        api.responses.put("continue 12", continueAnswer(0,
                "{\"contentId\":\"plex:10\",\"playContentId\":\"plex:12\",\"title\":\"Henry VI Part 3\",\"partIndex\":2,\"partCount\":5,\"playhead\":600,\"duration\":900,\"type\":\"album\",\"kind\":\"books\"}",
                "{\"contentId\":\"plex:622178\",\"title\":\"Indiana Jones - Raiders of the Lost Ark\",\"playhead\":385,\"duration\":691,\"type\":\"track\",\"kind\":\"books\"}",
                "{\"contentId\":\"plex:441034\",\"title\":\"Orlando Saunders\",\"playhead\":17,\"duration\":79,\"type\":\"track\",\"kind\":\"books\"}",
                "{\"contentId\":\"plex:5\",\"title\":\"A film\",\"playhead\":1200,\"duration\":7200,\"type\":\"movie\"}",
                "{\"contentId\":\"plex:6\",\"title\":\"A song\",\"playhead\":30,\"duration\":240,\"type\":\"track\",\"kind\":\"music\"}",
                "{\"contentId\":\"plex:727000\",\"title\":\"A single-file book\",\"playhead\":600,\"duration\":17687,\"type\":\"track\",\"kind\":\"books\"}"));
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "continue").put("limit", 8)).body.getJSONArray("items");
        assertEquals(2, items.length());
        assertEquals("Henry VI Part 3", items.getJSONObject(0).getString("title"));
        assertEquals("A single-file book", items.getJSONObject(1).getString("title"));
    }

    // ── video: Movies and Shows (Phase B1) ──────────────────────────────────────

    private void videoLibraries() throws Exception {
        api.responses.put("audioLibraries", new JSONObject().put("items", new org.json.JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("sectionId", "5").put("kind", "music"))).toString());
        api.responses.put("audioSources", "{\"items\":[{\"id\":\"plex:playlists\",\"title\":\"Playlists\"}]}");
        api.responses.put("libraries", "{\"items\":["
                + "{\"id\":\"plex:library/sections/3/all\",\"title\":\"Films\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/4/all\",\"title\":\"Series\",\"type\":\"show\"},"
                + "{\"id\":\"plex:library/sections/5/all\",\"title\":\"Music\",\"type\":\"artist\"},"
                + "{\"id\":\"plex:library/sections/6/all\",\"title\":\"Pictures\",\"type\":\"photo\"}]}");
    }

    @Test public void thePhonesLibraryListsMoviesAndShowsByTheirSectionType() throws Exception {
        videoLibraries();
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "library").put("surface", "phone")).body.getJSONArray("items");
        java.util.List<String> got = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) got.add(items.getJSONObject(i).getString("kind") + "=" + items.getJSONObject(i).getString("title"));
        assertEquals(java.util.Arrays.asList("library=Music", "library-movies=Films", "library-shows=Series", "lists=Playlists"), got);
        assertEquals("c:plex:library/sections/3/all", items.getJSONObject(1).getString("id"));
    }

    @Test public void theCarsSurfaceAndACallerThatNamesNoneNeverListVideoLibraries() throws Exception {
        videoLibraries();
        for (JSONObject request : new JSONObject[] { new JSONObject().put("op", "library").put("surface", "car"), new JSONObject().put("op", "library") }) {
            org.json.JSONArray items = cap.call(request).body.getJSONArray("items");
            java.util.List<String> kinds = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) kinds.add(items.getJSONObject(i).getString("kind"));
            assertEquals(java.util.Arrays.asList("library", "lists"), kinds);
        }
    }

    @Test public void theVideoLibrariesAreAskedOnceNotTwice() throws Exception {
        videoLibraries();
        cap.call(new JSONObject().put("op", "library").put("surface", "phone"));
        assertEquals(1, java.util.Collections.frequency(api.calls, "libraries"));
    }

    @Test public void theLibraryStillListsAudioWhenHomeCannotListVideoLibraries() throws Exception {
        videoLibraries();
        api.responses.remove("libraries");
        org.json.JSONArray items = cap.call(new JSONObject().put("op", "library").put("surface", "phone")).body.getJSONArray("items");
        assertEquals(2, items.length());
        assertFalse(cap.call(new JSONObject().put("op", "library").put("surface", "phone")).body.getBoolean("offline"));
    }

    @Test public void aVideoLevelIsAskedAsVideoAndTheAudioLevelOfTheSameIdStaysAudio() throws Exception {
        api.responses.put("list plex:library/sections/3/all 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:101\",\"title\":\"Sample Film\","
                + "\"itemType\":\"leaf\",\"type\":\"movie\",\"year\":2011,\"duration\":6120,\"play\":{\"contentId\":\"plex:101\"}}]}");
        JSONObject video = cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:library/sections/3/all").put("kind", "library-movies")).body;
        assertEquals("p:plex:101", video.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("movie", video.getJSONArray("items").getJSONObject(0).getString("kind"));
        JSONObject audio = cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:library/sections/3/all")).body;
        assertEquals("the same level without a video kind (the car) drops the film", 0, audio.getJSONArray("items").length());
    }

    @Test public void aSeasonIsAskedWithExpandSoItsEpisodesComeBack() throws Exception {
        api.responses.put("listExpanded plex:301 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:401\",\"title\":\"First Episode\",\"itemType\":\"leaf\","
                + "\"type\":\"episode\",\"parentIndex\":1,\"itemIndex\":1,\"duration\":2520,\"play\":{\"contentId\":\"plex:401\"}}]}");
        JSONObject r = cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:301").put("kind", "season")).body;
        assertEquals("p:plex:401|plex:301", r.getJSONArray("items").getJSONObject(0).getString("id"));
        assertTrue(api.calls.contains("listExpanded plex:301 50 0"));
        api.responses.put("list plex:200 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:301\",\"title\":\"Season 1\",\"itemType\":\"container\",\"type\":\"season\",\"itemIndex\":1,\"childCount\":12}]}");
        JSONObject show = cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:200").put("kind", "show")).body;
        assertEquals("12 episodes", show.getJSONArray("items").getJSONObject(0).getString("subtitle"));
    }

    @Test public void aVideoLevelNeverFallsBackToWhatIsKeptWhenHomeIsAway() throws Exception {
        api.down = true;
        MediaServiceCapability.Outcome r = cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:library/sections/3/all").put("kind", "library-movies"));
        assertEquals(502, r.status);
        assertEquals("unreachable", r.body.getString("reason"));
        assertFalse(r.body.has("offline"));
    }

    @Test public void aVideosPageHasItsSummaryYearRuntimeAndRating() throws Exception {
        api.responses.put("info plex:101", "{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"duration\":6120,"
                + "\"metadata\":{\"summary\":\"A short plot.\",\"year\":2011,\"rating\":7.4},\"thumbnail\":\"/api/v1/proxy/plex/library/metadata/101/thumb/1\",\"type\":\"movie\"}");
        JSONObject about = cap.call(new JSONObject().put("op", "about").put("id", "plex:101").put("video", true)).body.getJSONObject("about");
        assertEquals("Sample Film", about.getString("title"));
        assertEquals("A short plot.", about.getString("summary"));
        assertEquals("2011", about.getString("year"));
        assertEquals(6120, about.getLong("durationSec"));
        assertEquals("1 h 42 min", about.getString("runtime"));
        assertEquals("7.4", about.getString("rating"));
        assertEquals("movie", about.getString("kind"));
    }

    // ── Continue watching (Phase B2) ────────────────────────────────────────────

    private static final String CARRY = "{\"items\":["
            + "{\"contentId\":\"plex:101\",\"type\":\"movie\",\"title\":\"Sample Film\",\"playhead\":1500,\"duration\":6000,\"percent\":25,\"lastPlayed\":\"2026-11-20 10:00:00\",\"finished\":false,\"completedAt\":null,\"reason\":\"unfinished\"},"
            + "{\"contentId\":\"plex:201\",\"type\":\"episode\",\"title\":\"Pilot\",\"grandparentTitle\":\"Sample Show\",\"parentIndex\":1,\"itemIndex\":3,\"parentId\":200,\"librarySectionID\":4,\"librarySectionTitle\":\"Series\",\"playhead\":600,\"duration\":2520,\"percent\":24,\"lastPlayed\":\"2026-11-25 10:00:00\",\"finished\":false,\"reason\":\"unfinished\"},"
            + "{\"contentId\":\"plex:301\",\"title\":\"A Book\",\"playContentId\":\"plex:302\",\"partIndex\":2,\"kind\":\"books\",\"type\":\"track\",\"playhead\":600,\"duration\":3600,\"lastPlayed\":\"2026-11-26 10:00:00\"}"
            + "],\"nowOn\":[]}";

    private org.json.JSONArray watching() throws Exception {
        return cap.call(new JSONObject().put("op", "continue-watching")).body.getJSONArray("items");
    }

    @Test public void continueWatchingIsTheVideoRowsOfCarryOnNewestFirst() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        JSONObject body = cap.call(new JSONObject().put("op", "continue-watching")).body;
        org.json.JSONArray items = body.getJSONArray("items");
        assertEquals(2, items.length());
        assertEquals("plex:201", items.getJSONObject(0).getString("contentId"));
        assertEquals("S1 E3 · 32 min left", items.getJSONObject(0).getString("subtitle"));
        assertEquals("the backend's bare numeric parentId becomes the season", "p:plex:201|plex:200", items.getJSONObject(0).getString("id"));
        assertEquals("plex:101", items.getJSONObject(1).getString("contentId"));
        assertFalse(body.getBoolean("offline"));
        assertTrue(api.calls.contains("carryOn 60"));
    }

    @Test public void continueWatchingNeverTouchesContinueListening() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        api.responses.put("continue 12", "{\"items\":[],\"reviewCount\":0}");
        watching();
        for (String c : api.calls) assertFalse("video is not read from the audio route: " + c, c.startsWith("continue "));
    }

    @Test public void aHomeWithoutTheRouteDrawsNoRowAndIsNotOffline() throws Exception {
        api.carryStatus = 404;
        JSONObject body = cap.call(new JSONObject().put("op", "continue-watching")).body;
        assertEquals(0, body.getJSONArray("items").length());
        assertFalse(body.getBoolean("offline"));
    }

    @Test public void offlineDrawsNoRowAndSaysSo() throws Exception {
        api.down = true;
        JSONObject body = cap.call(new JSONObject().put("op", "continue-watching")).body;
        assertEquals(0, body.getJSONArray("items").length());
        assertTrue(body.getBoolean("offline"));
        api.down = false;
        api.carryStatus = 503;
        assertTrue(cap.call(new JSONObject().put("op", "continue-watching")).body.getBoolean("offline"));
    }

    @Test public void aSecondAskWithinTheMinuteIsAnsweredFromMemory() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        watching();
        now += 30_000;
        watching();
        assertEquals(1, java.util.Collections.frequency(api.calls, "carryOn 60"));
        now += 31_000;
        watching();
        assertEquals(2, java.util.Collections.frequency(api.calls, "carryOn 60"));
    }

    @Test public void aRemovedRowStaysGoneEvenBeforeHomeHeardAndTheMemoryIsStale() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        watching();
        api.hideStatus = 404;   // home has not got the route yet: the hide waits on the phone
        cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:201").put("hidden", true));
        org.json.JSONArray items = watching();
        assertEquals(1, items.length());
        assertEquals("plex:101", items.getJSONObject(0).getString("contentId"));
        assertEquals("the hide made the memory stale", 2, java.util.Collections.frequency(api.calls, "carryOn 60"));
    }

    @Test public void markingWatchedAsksHomeAgain() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        watching();
        cap.call(new JSONObject().put("op", "mark-finished").put("ids", new org.json.JSONArray().put("plex:101")).put("finished", true));
        watching();
        assertEquals(2, java.util.Collections.frequency(api.calls, "carryOn 60"));
        assertEquals(java.util.Arrays.asList("plex:101=true"), api.marked);
    }

    @Test public void theLimitCutsTheRows() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        assertEquals(1, cap.call(new JSONObject().put("op", "continue-watching").put("limit", 1)).body.getJSONArray("items").length());
    }

    // ── search finds video (Phase B3) ───────────────────────────────────────────

    private static final String HUB = "{\"items\":["
            + "{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"itemType\":\"leaf\",\"metadata\":{\"type\":\"movie\",\"year\":2011,\"librarySectionTitle\":\"Films\"}},"
            + "{\"id\":\"plex:200\",\"title\":\"Sample Show\",\"itemType\":\"container\",\"metadata\":{\"type\":\"show\",\"librarySectionTitle\":\"Series\"}}]}";

    @Test public void thePhonesLookupGroupsMoviesAndShowsAndTheCarsSearchStaysAudio() throws Exception {
        api.responses.put("audioLibraries", "{\"items\":[]}");
        api.responses.put("search sample 60", HUB);
        JSONObject phone = cap.call(new JSONObject().put("op", "lookup").put("query", "sample").put("surface", "phone")).body;
        assertEquals("movies", phone.getJSONArray("groups").getJSONObject(0).getString("key"));
        assertEquals("shows", phone.getJSONArray("groups").getJSONObject(1).getString("key"));
        JSONObject car = cap.call(new JSONObject().put("op", "search").put("query", "sample")).body;
        assertFalse(car.toString().contains("Sample Film"));
        assertFalse(car.toString().contains("Sample Show"));
    }

    @Test public void aLookupThatNamesNoSurfaceIsAudioOnly() throws Exception {
        api.responses.put("audioLibraries", "{\"items\":[]}");
        api.responses.put("search sample 60", HUB);
        assertEquals(0, cap.call(new JSONObject().put("op", "lookup").put("query", "sample")).body.getJSONArray("groups").length());
    }

    /** The info route has no watch state: the page header must not claim "not watched" or "no place" from it. */
    @Test public void aVideosAboutFromInfoWithNoWatchStateLeavesItOut() throws Exception {
        api.responses.put("info plex:101", "{\"contentId\":\"plex:101\",\"id\":\"plex:101\",\"type\":\"movie\",\"title\":\"Sample Film\",\"duration\":6120,"
                + "\"metadata\":{\"type\":\"movie\",\"summary\":\"A short plot.\",\"year\":2011}}");
        JSONObject about = cap.call(new JSONObject().put("op", "about").put("id", "plex:101").put("video", true)).body.getJSONObject("about");
        assertFalse(about.has("watched"));
        assertFalse(about.has("resumeSec"));
    }

    @Test public void aMarkMakesTheVideoLevelsAskHomeAgain() throws Exception {
        api.responses.put("list plex:library/sections/3/all 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"itemType\":\"leaf\",\"type\":\"movie\"}]}");
        JSONObject browse = new JSONObject().put("op", "browse").put("parent", "c:plex:library/sections/3/all").put("kind", "library-movies");
        cap.call(browse);
        cap.call(browse);
        assertEquals("held for a minute", 1, java.util.Collections.frequency(api.calls, "list plex:library/sections/3/all 50 0"));
        cap.call(new JSONObject().put("op", "mark-finished").put("ids", new org.json.JSONArray().put("plex:101")).put("finished", true));
        cap.call(browse);
        assertEquals("a mark makes the held levels stale", 2, java.util.Collections.frequency(api.calls, "list plex:library/sections/3/all 50 0"));
    }

    @Test public void aVideoLevelIsNeverServedStaleWhenHomeIsAway() throws Exception {
        api.responses.put("list plex:library/sections/3/all 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"itemType\":\"leaf\",\"type\":\"movie\"}]}");
        JSONObject browse = new JSONObject().put("op", "browse").put("parent", "c:plex:library/sections/3/all").put("kind", "library-movies");
        assertEquals(200, cap.call(browse).status);
        now += 120_000;
        api.down = true;
        assertEquals("an answer gone stale is not shown as if it were now", 502, cap.call(browse).status);
    }

    @Test public void anEpisodeRowsAddToQueueResolvesThroughTheUnfilteredFallback() throws Exception {
        api.responses.put("queue plex:301", "{\"items\":[]}");
        api.responses.put("queueUnfiltered plex:301", "{\"items\":[{\"contentId\":\"plex:401\",\"title\":\"E1\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/s/401\",\"parentIndex\":1,\"itemIndex\":1}]}");
        JSONObject r = cap.call(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("p:plex:401|plex:301"))).body;
        assertEquals("plex:401", r.getJSONArray("tracks").getJSONObject(0).getString("id"));
        assertTrue(r.getJSONArray("tracks").getJSONObject(0).getBoolean("video"));
    }

    @Test public void aHideThatLandsWhileCarryOnIsBeingFetchedDoesNotComeBack() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        api.duringCarryOn = () -> {
            try { cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:201").put("hidden", true)); }
            catch (Exception e) { throw new IllegalStateException(e); }
        };
        org.json.JSONArray first = watching();
        api.duringCarryOn = null;
        for (int i = 0; i < first.length(); i++) assertNotEquals("plex:201", first.getJSONObject(i).getString("contentId"));
        org.json.JSONArray again = watching();
        for (int i = 0; i < again.length(); i++) assertNotEquals("home's old answer must not bring it back", "plex:201", again.getJSONObject(i).getString("contentId"));
        now += 200_000;   // home has long since heard the hide: the tombstone is forgotten, home's answer rules
        api.responses.put("carryOn 60", "{\"items\":[]}");
        assertEquals(0, watching().length());
    }

    @Test public void undoingAHideBringsTheRowBack() throws Exception {
        api.responses.put("carryOn 60", CARRY);
        cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:201").put("hidden", true));
        cap.call(new JSONObject().put("op", "continue-hide").put("contentId", "plex:201").put("hidden", false));
        assertEquals(2, watching().length());
    }

    @Test public void rowsInALibraryThatIsNotVideoAreLeftOut() throws Exception {
        api.responses.put("libraries", "{\"items\":[{\"id\":\"plex:library/sections/4/all\",\"title\":\"Series\",\"type\":\"show\"},"
                + "{\"id\":\"plex:library/sections/3/all\",\"title\":\"Films\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/5/all\",\"title\":\"Music\",\"type\":\"artist\"}]}");
        api.responses.put("carryOn 60", CARRY.replace("\"contentId\":\"plex:101\"", "\"librarySectionID\":5,\"librarySectionTitle\":\"Music\",\"contentId\":\"plex:101\""));
        org.json.JSONArray items = watching();
        assertEquals(1, items.length());
        assertEquals("plex:201", items.getJSONObject(0).getString("contentId"));
    }

    @Test public void aSearchHidesAFilmInALibraryThePhoneDoesNotList() throws Exception {
        api.responses.put("audioLibraries", "{\"items\":[]}");
        api.responses.put("libraries", "{\"items\":[{\"id\":\"plex:library/sections/3/all\",\"title\":\"Films\",\"type\":\"movie\"}]}");
        api.responses.put("search sample 60", "{\"items\":["
                + "{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"itemType\":\"leaf\",\"metadata\":{\"type\":\"movie\",\"librarySectionTitle\":\"Films\"}},"
                + "{\"id\":\"plex:102\",\"title\":\"Sample Concert\",\"itemType\":\"leaf\",\"metadata\":{\"type\":\"movie\",\"librarySectionTitle\":\"Music\"}}]}");
        JSONObject r = cap.call(new JSONObject().put("op", "lookup").put("query", "sample").put("surface", "phone")).body;
        assertTrue(r.toString().contains("Sample Film"));
        assertFalse(r.toString().contains("Sample Concert"));
    }

    private static String realEpisode(int id, int n) {
        return "{\"id\":\"plex:" + id + "\",\"contentId\":\"plex:" + id + "\",\"title\":\"Episode " + n + "\",\"source\":\"plex\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/library/parts/" + id + "/1587336605/file.mp4\",\"mediaType\":\"video\",\"format\":\"video\","
                + "\"duration\":1404,\"resumable\":true,\"resumePosition\":null,\"parentId\":\"700\",\"parentIndex\":2,\"itemIndex\":" + n + ",\"listId\":null}";
    }

    private static String realAudioOnly(int id, int n) {
        return "{\"id\":\"plex:" + id + "\",\"contentId\":\"plex:" + id + "\",\"title\":\"Episode " + n + "\",\"source\":\"plex\","
                + "\"mediaUrl\":\"/api/v1/proxy/audio/plex/" + id + "?stream=audio\",\"mediaType\":\"audio\",\"format\":\"mp3\","
                + "\"duration\":1404,\"resumable\":false,\"parentId\":\"700\",\"parentIndex\":2,\"itemIndex\":" + n + ",\"listId\":null}";
    }

    private void realSeason() {
        api.responses.put("queueUnfiltered plex:700", "{\"items\":[" + realEpisode(701, 1) + "," + realEpisode(702, 2) + "," + realEpisode(703, 3) + "]}");
        api.responses.put("queue plex:700", "{\"items\":[" + realAudioOnly(701, 1) + "," + realAudioOnly(702, 2) + "," + realAudioOnly(703, 3) + "]}");
        api.responses.put("list plex:library/sections/4/all 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:200\",\"title\":\"Sample Show\",\"itemType\":\"container\",\"type\":\"show\"}]}");
        api.responses.put("list plex:200 50 0", "{\"total\":1,\"items\":[{\"id\":\"plex:700\",\"title\":\"Season 2\",\"itemType\":\"container\",\"type\":\"season\",\"itemIndex\":2,\"childCount\":3}]}");
        api.responses.put("listExpanded plex:700 50 0", "{\"total\":3,\"items\":["
                + "{\"id\":\"plex:701\",\"title\":\"Episode 1\",\"itemType\":\"leaf\",\"type\":\"episode\",\"parentIndex\":2,\"itemIndex\":1},"
                + "{\"id\":\"plex:702\",\"title\":\"Episode 2\",\"itemType\":\"leaf\",\"type\":\"episode\",\"parentIndex\":2,\"itemIndex\":2}]}");
    }

    private org.json.JSONArray tracksOf(JSONObject request) throws Exception {
        return cap.call(request).body.getJSONArray("tracks");
    }

    @Test public void anEpisodeWithTheVideoFlagResolvesAsVideoThroughTheCapability() throws Exception {
        realSeason();
        org.json.JSONArray t = tracksOf(new JSONObject().put("op", "resolve").put("video", true).put("ids", new org.json.JSONArray().put("p:plex:702|plex:700")));
        assertEquals(3, t.length());
        for (int i = 0; i < t.length(); i++) assertTrue(t.getJSONObject(i).getBoolean("video"));
    }

    /**
     * The backend's audio-only profile answers a video season as mp3 renditions of its episodes. A
     * request for a video the phone already listed must never take that answer, whichever path asked
     * (Play next, a retry, a first tap): the payload knows the ids it listed as video.
     */
    @Test public void aVideoTheLevelsListedIsNeverResolvedAsAnAudioRendition() throws Exception {
        realSeason();
        cap.call(new JSONObject().put("op", "browse").put("parent", "c:plex:700").put("kind", "season"));
        org.json.JSONArray t = tracksOf(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("p:plex:702|plex:700")));
        for (int i = 0; i < t.length(); i++) {
            assertTrue(t.getJSONObject(i).getString("id") + " is video", t.getJSONObject(i).getBoolean("video"));
            assertFalse(t.getJSONObject(i).getString("url").contains("/proxy/audio/"));
        }
        assertFalse("the audio-only profile was not asked", api.calls.contains("queue plex:700"));
        org.json.JSONArray whole = tracksOf(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("c:plex:700")));
        assertTrue(whole.getJSONObject(0).getBoolean("video"));
    }

    @Test public void anIdNeverListedAsVideoStillTakesTheAudioProfile() throws Exception {
        realSeason();
        org.json.JSONArray t = tracksOf(new JSONObject().put("op", "resolve").put("ids", new org.json.JSONArray().put("c:plex:700")));
        assertFalse(t.getJSONObject(0).optBoolean("video"));
    }

    // ── the error ladder's calls, the Plex session, mobile quality (Phase A5) ─────

    @Test public void theBackendIsAskedToCheckAFileAndTheStateComesBack() throws Exception {
        api.checkAnswer = "{\"state\":\"unreadable\",\"contentId\":\"plex:7284\",\"steps\":[]}";
        JSONObject r = cap.call(new JSONObject().put("op", "media-source-check").put("contentId", "plex:7284")).body;
        assertTrue(r.getBoolean("ok"));
        assertEquals("unreadable", r.getString("state"));
        assertEquals(java.util.Arrays.asList("plex:7284"), api.checked);
        assertEquals(400, cap.call(new JSONObject().put("op", "media-source-check").put("contentId", "not an id")).status);
    }

    @Test public void aCheckThatCannotBeMadeIsNotAnError() throws Exception {
        api.down = true;
        JSONObject r = cap.call(new JSONObject().put("op", "media-source-check").put("contentId", "plex:7284")).body;
        assertTrue(r.getBoolean("ok"));
        assertEquals("unknown", r.getString("state"));
    }

    @Test public void aPlexTranscodeSessionIsStoppedOnlyByItsUuid() throws Exception {
        String uuid = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";
        assertTrue(cap.call(new JSONObject().put("op", "plex-session-stop").put("session", uuid)).body.getBoolean("ok"));
        assertEquals(java.util.Arrays.asList(uuid), api.stopped);
        assertEquals(400, cap.call(new JSONObject().put("op", "plex-session-stop").put("session", "../x")).status);
        assertEquals(1, api.stopped.size());
    }

    @Test public void onAMeteredLinkAVideoIsMintedCappedAndHls() throws Exception {
        realSeason();
        org.json.JSONArray t = tracksOf(new JSONObject().put("op", "resolve").put("video", true).put("metered", true)
                .put("ids", new org.json.JSONArray().put("p:plex:702|plex:700")));
        for (int i = 0; i < t.length(); i++) {
            JSONObject track = t.getJSONObject(i);
            assertTrue(track.getString("url"), track.getString("url").contains("/api/v1/proxy/plex/stream/" + track.getString("id").substring(5) + "?"));
            assertTrue(track.getString("url").contains("maxResolution=720&maxVideoBitrate=4000"));
            assertEquals("hls_video", track.getString("format"));
            assertEquals("application/x-mpegURL", track.getString("mime"));
        }
        org.json.JSONArray plain = tracksOf(new JSONObject().put("op", "resolve").put("video", true)
                .put("ids", new org.json.JSONArray().put("p:plex:702|plex:700")));
        assertTrue(plain.getJSONObject(0).getString("url").contains("/library/parts/"));
        assertFalse(plain.getJSONObject(0).getString("url").contains("maxResolution"));
    }

    @Test public void audioIsNeverCappedWhateverTheLink() throws Exception {
        api.responses.put("queue plex:10", "{\"items\":[{\"contentId\":\"plex:11\",\"title\":\"A song\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/11\",\"duration\":200}]}");
        org.json.JSONArray t = tracksOf(new JSONObject().put("op", "resolve").put("metered", true).put("ids", new org.json.JSONArray().put("c:plex:10")));
        assertFalse(t.getJSONObject(0).getString("url").contains("maxResolution"));
    }

    /** A retry to This phone the server cannot play there: 409 {"error":"not playable on the phone"}. */
    @Test public void aRetryTheServerSaysIsNotPlayableOnThePhoneIsUnplayable() throws Exception {
        api.shareRetryCode = 409;
        api.shareRetryBody = "{\"error\":\"not playable on the phone\"}";
        JSONObject r = cap.call(new JSONObject().put("op", "share-retry").put("jobId", "s0123456789ab").put("target", "phone")).body;
        assertEquals("unplayable", r.getString("result"));
        api.shareRetryCode = 409;
        api.shareRetryBody = "{\"error\":\"something else\"}";
        assertEquals("another 409 is a plain error", "error", cap.call(new JSONObject().put("op", "share-retry").put("jobId", "s0123456789ab")).body.getString("result"));
    }
}
