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

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** The library's Read along section and its levels (readalong spec 8.1 to 8.4, task B13). */
public class ReadAlongLibraryTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();
    private long now = 0;

    private static final String CATALOG = "{\"items\":["
            + "{\"id\":\"text:scripture\",\"title\":\"Scripture\",\"kind\":\"collection\",\"count\":5},"
            + "{\"id\":\"text:talk/ldsgc\",\"title\":\"General Conference\",\"kind\":\"collection\",\"count\":12},"
            + "{\"id\":\"text:hymn\",\"title\":\"Hymns\",\"kind\":\"collection\",\"count\":341},"
            + "{\"id\":\"text:poem\",\"title\":\"Poems\",\"kind\":\"collection\",\"count\":1}]}";

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> now, x -> { });
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
        api.responses.put("audioLibraries", new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("sectionId", "5").put("kind", "music"))).toString());
        api.responses.put("audioSources", "{\"items\":[{\"id\":\"plex:playlists\",\"title\":\"Playlists\"}]}");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private static List<String> kindsAndTitles(JSONArray items) throws Exception {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) out.add(items.getJSONObject(i).getString("kind") + "=" + items.getJSONObject(i).getString("title"));
        return out;
    }

    // ── the library's first level ──────────────────────────────────────────────

    @Test public void theReadAlongSectionSitsBetweenTheAudioLibrariesAndTheLists() throws Exception {
        api.responses.put("text-collections", CATALOG);
        JSONArray items = cap.call(new JSONObject().put("op", "library")).body.getJSONArray("items");
        assertEquals(Arrays.asList("library=Music", "section=Read along", "collection=Scripture", "collection=General Conference",
                "collection=Hymns", "collection=Poems", "lists=Playlists"), kindsAndTitles(items));
        JSONObject scripture = items.getJSONObject(2);
        assertEquals("c:text:scripture", scripture.getString("id"));
        assertEquals("5 volumes", scripture.getString("subtitle"));
        assertEquals("341 hymns", items.getJSONObject(4).getString("subtitle"));
        assertEquals("1 collection", items.getJSONObject(5).getString("subtitle"));
    }

    @Test public void aHomeWithoutTheCatalogRouteHasNoSectionAtAll() throws Exception {
        // FakeMediaApi answers 404 for a route with no response.
        JSONObject body = cap.call(new JSONObject().put("op", "library")).body;
        assertEquals(Arrays.asList("library=Music", "lists=Playlists"), kindsAndTitles(body.getJSONArray("items")));
        assertFalse(body.getBoolean("offline"));
    }

    @Test public void anEmptyCatalogIsNoHeadingEither() throws Exception {
        assertEquals(0, Lookup.readAlong(new JSONObject().put("items", new JSONArray())).length());
        assertEquals(0, Lookup.readAlong(null).length());
        JSONArray odd = Lookup.readAlong(new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:9").put("title", "Not text"))
                .put(new JSONObject().put("id", "text:hymn").put("title", ""))));
        assertEquals("rows that are not a text collection are left out, and with them the heading", 0, odd.length());
    }

    @Test public void videoLibrariesGoBeforeTheReadAlongSection() throws Exception {
        JSONArray root = Lookup.withReadAlong(new JSONArray()
                .put(new JSONObject().put("id", "c:plex:5").put("title", "Music").put("kind", "library"))
                .put(new JSONObject().put("id", "s:0|plex:playlists").put("title", "Playlists").put("kind", "lists")),
                Lookup.readAlong(new JSONObject(CATALOG)));
        JSONArray withVideo = Lookup.withVideo(root, new JSONArray().put(new JSONObject().put("id", "c:plex:3").put("title", "Movies").put("kind", "library-movies")));
        List<String> got = kindsAndTitles(withVideo);
        assertEquals("library-movies=Movies", got.get(1));
        assertEquals("section=Read along", got.get(2));
        assertEquals("lists=Playlists", got.get(got.size() - 1));
    }

    @Test public void offlineTheSectionListsOnlyTheKeptText() throws Exception {
        JSONArray scripture = new JSONArray().put(new JSONObject().put("id", "readalong:scripture/bom/sebom/1").put("title", "Alma 1").put("textKind", "scripture"));
        JSONArray music = new JSONArray().put(new JSONObject().put("id", "plex:101").put("title", "Song"));
        List<JSONObject> kept = Arrays.asList(
                new JSONObject().put("contentId", "text:scripture/bom/alma").put("title", "Alma").put("tracks", scripture),
                new JSONObject().put("contentId", "plex:100").put("title", "An Album").put("tracks", music),
                new JSONObject().put("contentId", "talk:ldsgc/ldsgc202510/12").put("title", "A Talk")
                        .put("tracks", new JSONArray().put(new JSONObject().put("id", "talk:ldsgc/ldsgc202510/12").put("textKind", "talk"))));
        JSONArray out = Lookup.offlineLibrary(kept, 200);
        assertEquals(Arrays.asList("kept=An Album", "section=Read along", "kept=Alma", "kept=A Talk"), kindsAndTitles(out));
        assertEquals("c:text:scripture/bom/alma", out.getJSONObject(2).getString("id"));
        assertEquals("nothing text kept: no heading", Arrays.asList("kept=An Album"),
                kindsAndTitles(Lookup.offlineLibrary(Arrays.asList(kept.get(1)), 200)));
    }

    @Test public void theOfflineLibraryOpShowsTheKeptTextUnderItsHeading() throws Exception {
        JSONArray tracks = new JSONArray().put(new JSONObject().put("id", "singalong:hymn/5").put("url", "https://home.example/h/5")
                .put("title", "High on the Mountain Top").put("durationMs", 240_000).put("textKind", "hymn"));
        cap.kept().save("singalong:hymn/5", "High on the Mountain Top", null, tracks, 1, "album");
        api.down = true;
        JSONObject body = cap.call(new JSONObject().put("op", "library")).body;
        assertTrue(body.getBoolean("offline"));
        assertEquals(Arrays.asList("section=Read along", "kept=High on the Mountain Top"), kindsAndTitles(body.getJSONArray("items")));
    }

    // ── a level ────────────────────────────────────────────────────────────────

    private static final String ALMA = "{\"id\":\"text:scripture/bom/alma\",\"title\":\"Alma\",\"kind\":\"book\","
            + "\"parents\":[{\"id\":\"text:scripture\",\"title\":\"Scripture\"},{\"id\":\"text:scripture/bom\",\"title\":\"Book of Mormon\"}],"
            + "\"items\":["
            + "{\"id\":\"readalong:scripture/bom/sebom/31103\",\"title\":\"Alma 1\",\"line2\":\"9 min\",\"kind\":\"scripture\",\"playable\":true,\"browsable\":false,"
            + "\"listId\":\"text:scripture/bom/alma\",\"durationSec\":540,\"chapter\":1,\"progress\":1},"
            + "{\"id\":\"readalong:scripture/bom/sebom/31136\",\"title\":\"Alma 2\",\"line2\":\"\",\"kind\":\"scripture\",\"playable\":true,\"browsable\":false,"
            + "\"listId\":\"text:scripture/bom/alma\",\"chapter\":2},"
            + "{\"id\":\"bad id with spaces\",\"title\":\"x\",\"kind\":\"scripture\",\"playable\":true,\"browsable\":false},"
            + "{\"id\":\"readalong:scripture/bom/sebom/9\",\"title\":\"Odd\",\"kind\":\"mystery\",\"playable\":true,\"browsable\":false}"
            + "],\"total\":4}";

    @Test public void aBooksChaptersPlayFromThemselvesWithTheRestOfTheBook() throws Exception {
        List<MediaNode> nodes = BrowseTree.fromTextBrowse(new JSONObject(ALMA)).nodes;
        assertEquals(2, nodes.size());
        JSONObject first = nodes.get(0).toJson();
        assertEquals("p:readalong:scripture/bom/sebom/31103|text:scripture/bom/alma", first.getString("id"));
        assertEquals("chapter", first.getString("kind"));
        assertEquals("scripture", first.getString("textKind"));
        assertEquals("9 min", first.getString("subtitle"));
        assertEquals(540, first.getLong("durationSec"));
        assertEquals(1, first.getInt("chapter"));
        assertEquals(1.0, first.getDouble("progress"), 0.0);
        JSONObject second = nodes.get(1).toJson();
        assertFalse("no progress is none", second.has("progress"));
        assertFalse(second.has("durationSec"));
        assertTrue(second.getBoolean("playable"));
        assertFalse(second.getBoolean("browsable"));
    }

    @Test public void containerRowsOpenAndNameTheLevelTheyWereListedIn() throws Exception {
        List<MediaNode> nodes = BrowseTree.fromTextBrowse(new JSONObject("{\"id\":\"text:scripture/bom\",\"title\":\"Book of Mormon\",\"kind\":\"collection\","
                + "\"items\":[{\"id\":\"text:scripture/bom/1-nephi\",\"title\":\"1 Nephi\",\"line2\":\"22 chapters\",\"kind\":\"book\",\"playable\":false,\"browsable\":true}]}")).nodes;
        JSONObject row = nodes.get(0).toJson();
        assertEquals("c:text:scripture/bom/1-nephi", row.getString("id"));
        assertEquals("book", row.getString("kind"));
        assertEquals("22 chapters", row.getString("subtitle"));
        assertEquals("Book of Mormon", row.getString("byline"));
        assertFalse(row.has("textKind"));
    }

    @Test public void aHymnPlaysAloneAndCarriesItsNumber() throws Exception {
        List<MediaNode> nodes = BrowseTree.fromTextBrowse(new JSONObject("{\"id\":\"text:hymn\",\"title\":\"Hymns\",\"kind\":\"collection\",\"items\":["
                + "{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"line2\":\"4 min\",\"kind\":\"hymn\",\"playable\":true,\"browsable\":false,\"durationSec\":240,\"number\":5}]}")).nodes;
        JSONObject row = nodes.get(0).toJson();
        assertEquals("p:singalong:hymn/5", row.getString("id"));
        assertEquals(5, row.getInt("number"));
        assertEquals("hymn", row.getString("kind"));
    }

    @Test public void sessionsBecomeHeadingsOnlyWhenTheRowsCarryThem() throws Exception {
        String talk = "{\"id\":\"talk:ldsgc/ldsgc202510/%d\",\"title\":\"Talk %d\",\"line2\":\"Elder A · 13 min\",\"kind\":\"talk\",\"playable\":true,\"browsable\":false,"
                + "\"listId\":\"text:talk/ldsgc/ldsgc202510\"%s}";
        String with = "{\"title\":\"October 2025\",\"items\":[" + String.format(talk, 1, 1, ",\"session\":\"Saturday Morning\"") + ","
                + String.format(talk, 2, 2, ",\"session\":\"Saturday Morning\"") + "," + String.format(talk, 3, 3, ",\"session\":\"Saturday Afternoon\"") + "]}";
        List<MediaNode> nodes = BrowseTree.fromTextBrowse(new JSONObject(with)).nodes;
        List<String> got = new ArrayList<>();
        for (MediaNode n : nodes) got.add(n.facts.getString("kind") + "=" + n.title);
        assertEquals(Arrays.asList("section=Saturday Morning", "lecture=Talk 1", "lecture=Talk 2", "section=Saturday Afternoon", "lecture=Talk 3"), got);
        assertFalse(nodes.get(0).browsable || nodes.get(0).playable);
        String without = "{\"title\":\"October 2025\",\"items\":[" + String.format(talk, 1, 1, "") + "," + String.format(talk, 2, 2, "") + "]}";
        assertEquals(2, BrowseTree.fromTextBrowse(new JSONObject(without)).nodes.size());
    }

    @Test public void aTextLevelIsAskedOfTheBrowseRouteHeldAMinuteAndServedLastWhenHomeIsAway() throws Exception {
        api.responses.put("text-browse scripture/bom/alma", ALMA);
        JSONObject first = cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:scripture/bom/alma").put("kind", "book")).body;
        assertEquals(2, first.getJSONArray("items").length());
        assertTrue(api.calls.contains("text-browse scripture/bom/alma"));
        assertFalse("never the list route", api.calls.contains("list text:scripture/bom/alma 50 0"));
        int asked = api.calls.size();
        cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:scripture/bom/alma").put("kind", "book"));
        assertEquals("fresh for a minute", asked, api.calls.size());
        now += 61_000;
        api.down = true;
        JSONObject stale = cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:scripture/bom/alma").put("kind", "book")).body;
        assertTrue(stale.getBoolean("ok"));
        assertEquals("the last answer offline", 2, stale.getJSONArray("items").length());
    }

    @Test public void aTextLevelNeverReadFailsWhenHomeIsAway() throws Exception {
        api.down = true;
        MediaServiceCapability.Outcome out = cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:hymn").put("kind", "collection"));
        assertEquals(502, out.status);
    }

    // ── Continue listening ─────────────────────────────────────────────────────

    @Test public void aScriptureBookInProgressSaysItsChapterAndWhatIsLeftInIt() throws Exception {
        JSONObject answer = new JSONObject().put("items", new JSONArray().put(new JSONObject()
                .put("contentId", "text:scripture/bom/alma").put("playContentId", "readalong:scripture/bom/sebom/40000")
                .put("title", "Alma").put("byline", "Book of Mormon").put("textKind", "scripture")
                .put("partTitle", "Chapter 32").put("partIndex", 32).put("partCount", 63)
                .put("playhead", 120).put("duration", 480).put("remainingSec", 90_000).put("duration", 480)));
        JSONObject row = BrowseTree.continueRows(BrowseTree.listeningOnly(answer), null, 6).getJSONObject(0);
        assertEquals("scripture", row.getString("textKind"));
        assertEquals("Chapter 32 of 63 · 6 min left in chapter", BrowseTree.continueLine(row));
        assertEquals("Chapter 32 of 63 · 6 min left in chapter", row.getString("textLine"));
    }

    @Test public void aConferenceAndAPoemCollectionCountTheirParts() throws Exception {
        JSONObject talk = new JSONObject().put("textKind", "talk").put("partTitle", "The Tongue of Angels").put("partIndex", 3).put("partCount", 33)
                .put("playhead", 60).put("duration", 540);
        assertEquals("Talk 3 of 33 · 8 min left in talk", BrowseTree.textContinueLine(talk));
        JSONObject poem = new JSONObject().put("textKind", "poem").put("partIndex", 2).put("partCount", 10).put("playhead", 50).put("duration", 60);
        assertEquals("Poem 2 of 10 · Under a minute left in poem", BrowseTree.textContinueLine(poem));
        JSONObject section = new JSONObject().put("textKind", "scripture").put("partTitle", "Section 4").put("partIndex", 4).put("partCount", 138)
                .put("playhead", 0).put("duration", 300);
        assertEquals("Section 4 of 138 · 5 min left in section", BrowseTree.textContinueLine(section));
    }

    @Test public void aShortTextCollectionIsStillListening() throws Exception {
        assertTrue(BrowseTree.listening(new JSONObject().put("textKind", "poem").put("partCount", 1).put("duration", 60)));
        assertFalse(BrowseTree.listening(new JSONObject().put("partCount", 1).put("duration", 60)));
    }

    // ── paging, home away, the car ─────────────────────────────────────────────

    private static String hymns(int n) {
        StringBuilder b = new StringBuilder("{\"id\":\"text:hymn\",\"title\":\"Hymns\",\"kind\":\"collection\",\"items\":[");
        for (int i = 1; i <= n; i++) {
            if (i > 1) b.append(',');
            b.append("{\"id\":\"singalong:hymn/").append(i).append("\",\"title\":\"Hymn ").append(i)
                    .append("\",\"kind\":\"hymn\",\"playable\":true,\"browsable\":false,\"number\":").append(i).append('}');
        }
        return b.append("],\"total\":").append(n).append('}').toString();
    }

    @Test public void aTextLevelIsPagedAtThePageSizeWithAMoreNode() throws Exception {
        BrowseTree.Level whole = BrowseTree.fromTextBrowse(new JSONObject(hymns(120)));
        List<MediaNode> first = BrowseTree.textPage(whole, "text:hymn", 0, 50);
        assertEquals(51, first.size());
        assertEquals("p:singalong:hymn/1", first.get(0).id);
        assertEquals("m:50|text:hymn", first.get(50).id);
        assertTrue(first.get(50).browsable);
        List<MediaNode> last = BrowseTree.textPage(whole, "text:hymn", 100, 50);
        assertEquals("the rest, no More", 20, last.size());
        assertEquals("p:singalong:hymn/101", last.get(0).id);
        assertTrue(BrowseTree.textPage(whole, "text:hymn", 500, 50).isEmpty());
    }

    @Test public void theBrowseOpPagesATextLevelFromOneReadOfIt() throws Exception {
        api.responses.put("text-browse hymn", hymns(120));
        JSONArray first = cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:hymn").put("kind", "collection")).body.getJSONArray("items");
        assertEquals(51, first.length());
        assertEquals("m:50|text:hymn", first.getJSONObject(50).getString("id"));
        JSONArray second = cap.call(new JSONObject().put("op", "browse").put("parent", "m:50|text:hymn")).body.getJSONArray("items");
        assertEquals("p:singalong:hymn/51", second.getJSONObject(0).getString("id"));
        assertEquals("m:100|text:hymn", second.getJSONObject(50).getString("id"));
        assertEquals("home is asked once for the level", 1, java.util.Collections.frequency(api.calls, "text-browse hymn"));
    }

    @Test public void homeKnownAwayAndTheLevelNeverReadOpensTheKeptCopyAtOnce() throws Exception {
        JSONArray tracks = new JSONArray().put(new JSONObject().put("id", "readalong:scripture/bom/sebom/1").put("url", "https://home.example/a/1")
                .put("title", "Alma 1").put("durationMs", 240_000).put("textKind", "scripture"));
        cap.kept().save("text:scripture/bom/alma", "Alma", null, tracks, 1, "book");
        api.down = true;
        cap.call(new JSONObject().put("op", "library"));   // home fails: known away for a while
        api.calls.clear();
        JSONArray items = cap.call(new JSONObject().put("op", "browse").put("parent", "c:text:scripture/bom/alma").put("kind", "book")).body.getJSONArray("items");
        assertEquals("p:readalong:scripture/bom/sebom/1|text:scripture/bom/alma", items.getJSONObject(0).getString("id"));
        assertFalse("home is not asked while known away", api.calls.contains("text-browse scripture/bom/alma"));
    }

    @Test public void theLibraryAsksTheTextCatalogOnItsOwnThread() throws Exception {
        final String[] thread = new String[1];
        FakeMediaApi watching = new FakeMediaApi() {
            @Override public JSONObject textCollections() throws Exception {
                thread[0] = Thread.currentThread().getName();
                return super.textCollections();
            }
        };
        watching.responses.putAll(api.responses);
        MediaServiceCapability own = new MediaServiceCapability(watching, () -> now, x -> { });
        CoreRuntime other = TestCore.create(tmp.newFolder());
        other.add(own);
        other.prepare(new JSONObject());
        other.settings().set(Backend.BASE_URL, "https://kiosk.example");
        own.call(new JSONObject().put("op", "library"));
        assertEquals(MediaServiceCapability.TEXT_CATALOG_THREAD, thread[0]);
        own.stop();
    }

    // ── the whole level's summary on every page ────────────────────────────────

    /** Psalms: 150 chapters of 60 s; {@code progress} by chapter number. */
    private static String psalms(java.util.Map<Integer, Double> progress) {
        StringBuilder b = new StringBuilder("{\"id\":\"text:scripture/ot/psalms\",\"title\":\"Psalms\",\"kind\":\"book\",\"items\":[");
        for (int i = 1; i <= 150; i++) {
            if (i > 1) b.append(',');
            b.append("{\"id\":\"readalong:scripture/ot/kjvf/").append(i).append("\",\"title\":\"Psalms ").append(i)
                    .append("\",\"kind\":\"scripture\",\"playable\":true,\"browsable\":false,\"listId\":\"text:scripture/ot/psalms\",")
                    .append("\"durationSec\":60,\"chapter\":").append(i);
            if (progress.containsKey(i)) b.append(",\"progress\":").append(progress.get(i));
            b.append('}');
        }
        return b.append("],\"total\":150}").toString();
    }

    private static String chapterId(int n) { return "p:readalong:scripture/ot/kjvf/" + n + "|text:scripture/ot/psalms"; }

    @Test public void everyPageSaysTheWholeBookAndWhereResumePlays() throws Exception {
        java.util.Map<Integer, Double> heard = new java.util.HashMap<>();
        heard.put(120, 0.4);   // on page 3 of 50
        api.responses.put("text-browse scripture/ot/psalms", psalms(heard));
        for (String parent : new String[] { "c:text:scripture/ot/psalms", "m:50|text:scripture/ot/psalms" }) {
            JSONObject level = cap.call(new JSONObject().put("op", "browse").put("parent", parent).put("kind", "book")).body.getJSONObject("level");
            assertEquals(150, level.getInt("total"));
            assertEquals(9000, level.getLong("totalDurationSec"));
            assertTrue(level.getBoolean("started"));
            assertEquals(chapterId(120), level.getString("resumeId"));
        }
    }

    @Test public void resumeIsTheChapterInProgressElseTheNextAfterTheLastHeard() throws Exception {
        java.util.Map<Integer, Double> heard = new java.util.HashMap<>();
        heard.put(1, 1.0); heard.put(2, 0.95); heard.put(3, 0.5);
        assertEquals(chapterId(3), BrowseTree.textSummary(BrowseTree.fromTextBrowse(new JSONObject(psalms(heard))).nodes).getString("resumeId"));
        heard.put(3, 1.0); heard.put(7, 0.92);
        assertEquals("the next unfinished after the last heard", chapterId(8),
                BrowseTree.textSummary(BrowseTree.fromTextBrowse(new JSONObject(psalms(heard))).nodes).getString("resumeId"));
        JSONObject fresh = BrowseTree.textSummary(BrowseTree.fromTextBrowse(new JSONObject(psalms(new java.util.HashMap<>()))).nodes);
        assertFalse(fresh.getBoolean("started"));
        assertFalse("nothing begun: Play, no resume point", fresh.has("resumeId"));
        java.util.Map<Integer, Double> all = new java.util.HashMap<>();
        for (int i = 1; i <= 150; i++) all.put(i, 1.0);
        assertFalse("all heard: none", BrowseTree.textSummary(BrowseTree.fromTextBrowse(new JSONObject(psalms(all))).nodes).has("resumeId"));
    }

    @Test public void sessionHeadingsAreNotCountedInTheSummary() throws Exception {
        String talks = "{\"title\":\"October 2025\",\"items\":["
                + "{\"id\":\"talk:ldsgc/ldsgc202510/1\",\"title\":\"A\",\"kind\":\"talk\",\"playable\":true,\"browsable\":false,\"session\":\"Saturday Morning\",\"durationSec\":600},"
                + "{\"id\":\"talk:ldsgc/ldsgc202510/2\",\"title\":\"B\",\"kind\":\"talk\",\"playable\":true,\"browsable\":false,\"session\":\"Saturday Afternoon\",\"durationSec\":300}]}";
        JSONObject level = BrowseTree.textSummary(BrowseTree.fromTextBrowse(new JSONObject(talks)).nodes);
        assertEquals(2, level.getInt("total"));
        assertEquals(900, level.getLong("totalDurationSec"));
    }
}
