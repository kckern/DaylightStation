package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.List;

public class BrowseTreeTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private Backend backend;

    @Before public void setUp() throws Exception {
        CoreRuntime core = TestCore.create(tmp.newFolder());
        backend = Backend.from(core);
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @Test public void rootsComeFromTheSettingAndAreAllBrowsable() {
        List<MediaNode> roots = BrowseTree.roots("Recent=recent; Browse=catalog ;Music=plex:5");
        assertEquals(3, roots.size());
        assertEquals("recent", roots.get(0).id);
        assertEquals("Recent", roots.get(0).title);
        assertEquals("catalog", roots.get(1).id);
        assertEquals("c:plex:5", roots.get(2).id);
        for (MediaNode n : roots) { assertTrue(n.browsable); assertFalse(n.playable); }
        assertNull(BrowseTree.rootsProblem("Recent=recent;Browse=catalog"));
    }

    @Test public void rootsAreLimitedToWhatACarShows() {
        assertEquals("must have at most 4 tabs (a car shows no more)", BrowseTree.rootsProblem("A=recent;B=catalog;C=plex:1;D=plex:2;E=plex:3"));
        assertEquals("must name at least one tab, as Label=target", BrowseTree.rootsProblem(""));
        assertEquals("must give each tab as Label=target, where a target is recent, continue, catalog, kept or a content id",
                BrowseTree.rootsProblem("Music=albums"));
        assertNotNull(BrowseTree.rootsProblem("=recent"));
        assertNotNull(BrowseTree.rootsProblem("Music=plex:../x"));
        assertNotNull("a label is short enough for a tab", BrowseTree.rootsProblem("A label far too long for the tab of a car's screen=recent"));
        assertTrue("a setting that cannot be used gives no tabs", BrowseTree.roots("Music=albums").isEmpty());
    }

    /** The list route copies an item's metadata onto the item and sends no metadata object. */
    @Test public void aListResponseMapsContainersAndPlayableLeaves() throws Exception {
        JSONObject response = new JSONObject("{\"total\":3,\"items\":["
                + "{\"id\":\"plex:10\",\"title\":\"Kind of Blue\",\"itemType\":\"container\",\"thumbnail\":\"/api/v1/proxy/plex/thumb/10\","
                + "\"type\":\"album\",\"parentTitle\":\"Miles Davis\",\"list\":{\"contentId\":\"plex:10\",\"plex\":10}},"
                + "{\"id\":\"plex:11\",\"title\":\"So What\",\"itemType\":\"leaf\",\"play\":{\"contentId\":\"plex:11\",\"plex\":11},"
                + "\"type\":\"track\",\"artist\":\"Miles Davis\",\"thumbnail\":null},"
                + "{\"id\":\"app:settings\",\"title\":\"Settings\",\"itemType\":\"leaf\"}]}");
        BrowseTree.Level level = BrowseTree.fromList(response, "plex:9", backend);
        List<MediaNode> nodes = level.nodes;
        assertEquals("an item that is neither a container nor playable is left out", 2, nodes.size());
        assertEquals(3, level.received);
        assertEquals(3, level.total);
        MediaNode album = nodes.get(0);
        assertEquals("c:plex:10", album.id);
        assertTrue(album.browsable);
        assertEquals("Miles Davis", album.subtitle);
        assertEquals("https://kiosk.example/api/v1/proxy/plex/thumb/10", album.artUrl);
        MediaNode track = nodes.get(1);
        assertEquals("the leaf remembers its container so the container can be queued", "p:plex:11|plex:9", track.id);
        assertTrue(track.playable);
        assertNull("a JSON null is not the string \"null\"", track.artUrl);
    }

    /** The list route turns a string of digits into a number, a title among them. */
    @Test public void aTitleThatArrivesAsANumberIsStillATitle() throws Exception {
        JSONObject response = new JSONObject("{\"items\":[{\"id\":\"plex:10\",\"title\":1984,\"itemType\":\"container\"}]}");
        assertEquals("1984", BrowseTree.fromList(response, "plex:9", backend).nodes.get(0).title);
    }

    @Test public void theRootCatalogHasNoParentToRemember() throws Exception {
        JSONObject response = new JSONObject("{\"items\":[{\"id\":\"plex:\",\"title\":\"Plex\",\"itemType\":\"container\"},"
                + "{\"id\":\"plex:audio\",\"title\":\"Music\",\"itemType\":\"container\"}]}");
        BrowseTree.Level level = BrowseTree.fromList(response, null, backend);
        assertEquals("c:plex:", level.nodes.get(0).id);
        assertEquals("c:plex:audio", level.nodes.get(1).id);
        assertEquals("the root answer carries no total", -1, level.total);
    }

    @Test public void whatIsNotWhatTheBackendDocumentsIsLeftOutAndNothingThrows() throws Exception {
        for (String odd : new String[] { "{}", "{\"items\":null}", "{\"items\":\"x\"}", "{\"items\":[null,7,\"x\",{},{\"id\":7},"
                + "{\"id\":\"no-colon\",\"itemType\":\"container\"},{\"id\":\"plex:../x\",\"itemType\":\"container\"},"
                + "{\"id\":\"plex:1|2\",\"itemType\":\"container\"},{\"id\":\"plex:3\",\"itemType\":\"leaf\",\"play\":\"yes\"}]}" }) {
            assertTrue(odd, BrowseTree.fromList(new JSONObject(odd), "plex:9", backend).nodes.isEmpty());
            assertTrue(odd, BrowseTree.fromRecent(new JSONObject(odd), backend).isEmpty());
        }
    }

    @Test public void artIsOnlyEverAnHttpsUrlOnTheBackend() throws Exception {
        JSONObject response = new JSONObject("{\"items\":["
                + "{\"id\":\"youtube:a\",\"title\":\"A\",\"itemType\":\"container\",\"thumbnail\":\"https://i.example.net/a.jpg\"},"
                + "{\"id\":\"retroarch:b\",\"title\":\"B\",\"itemType\":\"container\",\"thumbnail\":\"covers/b.png\"},"
                + "{\"id\":\"plex:c\",\"title\":\"C\",\"itemType\":\"container\",\"thumbnail\":\"//evil.example/c.png\"}]}");
        for (MediaNode n : BrowseTree.fromList(response, null, backend).nodes) assertNull(n.title, n.artUrl);

        CoreRuntime plain = TestCore.create(tmp.newFolder());
        Backend http = Backend.from(plain);
        plain.settings().set(Backend.BASE_URL, "http://192.0.2.10:3111");
        JSONObject one = new JSONObject("{\"items\":[{\"id\":\"plex:1\",\"title\":\"A\",\"itemType\":\"container\",\"thumbnail\":\"/api/v1/t/1\"}]}");
        assertNull("a car is never handed a plain-http image", BrowseTree.fromList(one, null, http).nodes.get(0).artUrl);
    }

    @Test public void recentEntriesArePlayableWithNoParent() throws Exception {
        JSONObject response = new JSONObject("{\"degraded\":false,\"items\":[{\"contentId\":\"plex:11\",\"title\":\"So What\",\"type\":\"track\","
                + "\"parentTitle\":\"Kind of Blue\",\"grandparentTitle\":\"Miles Davis\",\"thumbnail\":\"/api/v1/proxy/plex/thumb/11\"},"
                + "{\"contentId\":null,\"title\":\"broken\"},"
                + "{\"contentId\":\"plex:12\",\"title\":null}]}");
        List<MediaNode> nodes = BrowseTree.fromRecent(response, backend);
        assertEquals("an entry whose lookup failed has no title and is left out", 1, nodes.size());
        assertEquals("p:plex:11", nodes.get(0).id);
        assertEquals("Miles Davis", nodes.get(0).subtitle);
        assertTrue(nodes.get(0).toJson().getBoolean("playable"));
    }

    @Test public void recentOnlyAdvertisesAudioAndKeepsItsOrder() throws Exception {
        JSONObject response = new JSONObject("{\"items\":["
                + "{\"contentId\":\"plex:1\",\"title\":\"Film\",\"type\":\"movie\"},"
                + "{\"contentId\":\"plex:2\",\"title\":\"Track\",\"type\":\"track\"},"
                + "{\"contentId\":\"plex:3\",\"title\":\"Episode\",\"type\":\"episode\"},"
                + "{\"contentId\":\"plex:4\",\"title\":\"Unknown\"},"
                + "{\"contentId\":\"plex:5\",\"title\":\"Podcast\",\"type\":\"podcast\"}]}");
        List<MediaNode> nodes = BrowseTree.fromRecent(response, backend);
        assertEquals(2, nodes.size());
        assertEquals("p:plex:2", nodes.get(0).id);
        assertEquals("p:plex:5", nodes.get(1).id);
    }

    @Test public void aLongContainerIsShownAPageAtATimeWithAWayToTheRest() {
        java.util.List<MediaNode> fifty = new java.util.ArrayList<>();
        for (int i = 0; i < 50; i++) fifty.add(new MediaNode("p:plex:" + i + "|plex:9", "Track " + i, "", null, false, true));
        List<MediaNode> first = BrowseTree.paged(new BrowseTree.Level(fifty, 50, 120), "plex:9", 0, 50);
        assertEquals(51, first.size());
        MediaNode more = first.get(50);
        assertEquals("m:50|plex:9", more.id);
        assertEquals("More (51 to 100 of 120)", more.title);
        assertTrue(more.browsable);

        List<MediaNode> last = BrowseTree.paged(new BrowseTree.Level(fifty.subList(0, 20), 20, 120), "plex:9", 100, 50);
        assertEquals("the last page has no way onward", 20, last.size());

        assertEquals("with no total, a full page means there may be more", "m:50|plex:9",
                BrowseTree.paged(new BrowseTree.Level(fifty, 50, -1), "plex:9", 0, 50).get(50).id);
        assertEquals("More", BrowseTree.paged(new BrowseTree.Level(fifty, 50, -1), "plex:9", 0, 50).get(50).title);
        assertEquals("paging stops where a media id can no longer say where it is", 50,
                BrowseTree.paged(new BrowseTree.Level(fifty, 50, 1_000_000), "plex:9", MediaId.MAX_SKIP - 10, 50).size());
        assertEquals("a level never holds more than was asked for", 11,
                BrowseTree.paged(new BrowseTree.Level(fifty, 50, 50), "plex:9", 0, 10).size());
    }

    // ── search results (GET /api/v1/content/query/search) ────────────────────

    @Test public void aSearchResultIsAContainerToBrowseOrAnItemWithAStreamToPlay() throws Exception {
        org.json.JSONObject r = new org.json.JSONObject("{\"items\":["
                + "{\"id\":\"plex:100\",\"title\":\"Kind of Blue\",\"itemType\":\"container\",\"thumbnail\":\"/api/v1/display/plex/100\"},"
                + "{\"id\":\"plex:101\",\"title\":\"So What\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/plex/101\",\"metadata\":{\"artist\":\"Miles Davis\"}},"
                + "{\"id\":\"plex:102\",\"title\":\"A film\",\"mediaType\":\"video\",\"mediaUrl\":\"/v\"},"
                + "{\"id\":\"immich:9\",\"title\":\"A photo\",\"mediaType\":\"image\",\"mediaUrl\":\"/i\"},"
                + "{\"id\":\"plex:103\",\"title\":\"No stream\"},"
                + "{\"id\":\"https://evil.example/x\",\"title\":\"Bad\",\"itemType\":\"container\"},"
                + "{\"id\":\"plex:104\",\"itemType\":\"container\"},"
                + "{\"id\":\"plex:105\",\"title\":\"Off-site art\",\"itemType\":\"container\",\"thumbnail\":\"https://evil.example/a.jpg\"}"
                + "]}");
        java.util.List<MediaNode> nodes = BrowseTree.fromSearch(r, backend, 50);
        assertEquals(3, nodes.size());
        assertEquals("c:plex:100", nodes.get(0).id);
        assertTrue(nodes.get(0).browsable);
        assertEquals("https://kiosk.example/api/v1/display/plex/100", nodes.get(0).artUrl);
        assertEquals("p:plex:101", nodes.get(1).id);
        assertTrue(nodes.get(1).playable);
        assertEquals("Miles Davis", nodes.get(1).subtitle);
        assertEquals("c:plex:105", nodes.get(2).id);
        assertNull("art on another host is left out", nodes.get(2).artUrl);
    }

    /** The car's search is audio only (D3): a show or a season is a container, but not one the car can play. */
    @Test public void theCarsSearchLeavesOutShowsSeasonsAndFilms() throws Exception {
        org.json.JSONObject r = new org.json.JSONObject("{\"items\":["
                + "{\"id\":\"plex:200\",\"title\":\"A show\",\"itemType\":\"container\",\"metadata\":{\"type\":\"show\"}},"
                + "{\"id\":\"plex:201\",\"title\":\"A season\",\"itemType\":\"container\",\"metadata\":{\"type\":\"season\"}},"
                + "{\"id\":\"plex:202\",\"title\":\"A film\",\"itemType\":\"leaf\",\"metadata\":{\"type\":\"movie\"},\"mediaUrl\":\"/v\"},"
                + "{\"id\":\"plex:100\",\"title\":\"An album\",\"itemType\":\"container\",\"metadata\":{\"type\":\"album\"}}"
                + "]}");
        java.util.List<MediaNode> nodes = BrowseTree.fromSearch(r, backend, 50);
        assertEquals(1, nodes.size());
        assertEquals("c:plex:100", nodes.get(0).id);
    }

    @Test public void searchResultsAreBoundedAndAnAnswerThatIsNotOneIsEmpty() throws Exception {
        StringBuilder many = new StringBuilder("{\"items\":[");
        for (int i = 0; i < 80; i++) many.append(i == 0 ? "" : ",").append("{\"id\":\"plex:").append(i).append("\",\"title\":\"T\",\"itemType\":\"container\"}");
        assertEquals(25, BrowseTree.fromSearch(new org.json.JSONObject(many.append("]}").toString()), backend, 25).size());
        assertTrue(BrowseTree.fromSearch(null, backend, 25).isEmpty());
        assertTrue(BrowseTree.fromSearch(new org.json.JSONObject("{\"items\":5}"), backend, 25).isEmpty());
    }

    @Test public void theBestResultToPlayIsTheFirstEntryAsAnItem() {
        java.util.List<MediaNode> nodes = java.util.Arrays.asList(
                new MediaNode("m:50|plex:9", "More", "", null, true, false),
                new MediaNode("c:plex:100", "Album", "", null, true, false),
                new MediaNode("p:plex:101", "Track", "", null, false, true));
        assertEquals("p:plex:100", BrowseTree.best(nodes));
        assertEquals("p:plex:101", BrowseTree.best(nodes.subList(2, 3)));
        assertNull(BrowseTree.best(java.util.Collections.<MediaNode>emptyList()));
    }

    @Test public void aQueryIsCutTo200CharactersAndLosesItsControlCharacters() {
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < 250; i++) s.append('\u00e9');
        assertEquals(200, BrowseTree.searchText(s.toString()).length());
        assertEquals("a b c", BrowseTree.searchText(" a\nb\u0000c "));
        assertEquals("", BrowseTree.searchText(null));
        String cut = BrowseTree.searchText(new String(new char[250]).replace("\0", "\uD83C\uDFB5"));
        assertEquals("cut on whole characters", 200, cut.codePointCount(0, cut.length()));
        assertEquals(400, cut.length());
    }

    /** A book's parts point at the book's thumb: not their own art, so a row numbers them. */
    @Test public void aPartWithItsBooksThumbHasNoArtOfItsOwn() throws Exception {
        org.json.JSONObject part = new org.json.JSONObject().put("id", "plex:728065").put("albumId", 728064)
                .put("thumbnail", "/api/v1/proxy/plex/library/metadata/728064/thumb/1791241500");
        assertFalse(BrowseTree.ownArt(part));
        part.put("thumbnail", "/api/v1/proxy/plex/library/metadata/728065/thumb/1791241501");
        assertTrue(BrowseTree.ownArt(part));
        assertFalse(BrowseTree.ownArt(new org.json.JSONObject().put("albumId", 1)));
    }

    // ── video levels (Phase B1): movies, shows, seasons, episodes ───────────────

    private static final String MOVIES_PAGE = "{\"total\":3,\"items\":["
            + "{\"id\":\"plex:101\",\"title\":\"Sample Film\",\"itemType\":\"leaf\",\"type\":\"movie\",\"year\":2011,\"duration\":6120,"
            + "\"thumbnail\":\"/api/v1/proxy/plex/library/metadata/101/thumb/1\",\"play\":{\"contentId\":\"plex:101\"},\"watchProgress\":100,\"watchedDate\":\"2026-10-01\"},"
            + "{\"id\":\"plex:102\",\"title\":\"Another Film\",\"itemType\":\"leaf\",\"type\":\"movie\",\"duration\":5400,\"play\":{\"contentId\":\"plex:102\"}},"
            + "{\"id\":\"plex:103\",\"title\":\"A Clip With No Type\",\"itemType\":\"leaf\",\"type\":\"clip\",\"play\":{\"contentId\":\"plex:103\"}}]}";

    @Test public void aMoviesLibraryListsMovieTilesWithYearAndRuntime() throws Exception {
        BrowseTree.Level level = BrowseTree.fromVideoList(new JSONObject(MOVIES_PAGE), "plex:library/sections/3/all", "library-movies", backend);
        assertEquals("only movies, shows, seasons and episodes are listed", 2, level.nodes.size());
        assertEquals(3, level.total);
        MediaNode film = level.nodes.get(0);
        assertEquals("a movie is a leaf with no container: playing it never queues the library", "p:plex:101", film.id);
        assertTrue(film.playable);
        assertFalse(film.browsable);
        assertEquals("2011 \u00b7 1 h 42 min \u00b7 Watched", film.subtitle);
        assertEquals("https://kiosk.example/api/v1/proxy/plex/library/metadata/101/thumb/1", film.artUrl);
        JSONObject json = film.toJson();
        assertEquals("movie", json.getString("kind"));
        assertTrue(json.getBoolean("video"));
        assertTrue(json.getBoolean("watched"));
        assertEquals(6120, json.getLong("durationSec"));
        assertEquals("2011", json.getString("year"));
        assertEquals("", level.nodes.get(1).toJson().optString("year"));
        assertFalse(level.nodes.get(1).toJson().getBoolean("watched"));
    }

    @Test public void aShowIsAContainerWithItsEpisodeCount() throws Exception {
        JSONObject page = new JSONObject("{\"total\":1,\"items\":[{\"id\":\"plex:200\",\"title\":\"Sample Show\",\"itemType\":\"container\","
                + "\"type\":\"show\",\"year\":2008,\"childCount\":62}]}");
        MediaNode show = BrowseTree.fromVideoList(page, "plex:library/sections/4/all", "library-shows", backend).nodes.get(0);
        assertEquals("c:plex:200", show.id);
        assertTrue(show.browsable);
        assertEquals("2008 \u00b7 62 episodes", show.subtitle);
        assertEquals("show", show.toJson().getString("kind"));
    }

    @Test public void aShowListsItsSeasonsInOrder() throws Exception {
        JSONObject page = new JSONObject("{\"total\":2,\"items\":["
                + "{\"id\":\"plex:301\",\"title\":\"Season 1\",\"itemType\":\"container\",\"type\":\"season\",\"itemIndex\":1,\"childCount\":12},"
                + "{\"id\":\"plex:302\",\"title\":\"Season 2\",\"itemType\":\"container\",\"type\":\"season\",\"itemIndex\":2,\"childCount\":1}]}");
        List<MediaNode> seasons = BrowseTree.fromVideoList(page, "plex:200", "show", backend).nodes;
        assertEquals("c:plex:301", seasons.get(0).id);
        assertEquals("Season 1", seasons.get(0).title);
        assertEquals("12 episodes", seasons.get(0).subtitle);
        assertEquals("1 episode", seasons.get(1).subtitle);
        assertEquals(1, seasons.get(0).toJson().getInt("season"));
    }

    /** The list route's real watch fields on a part-watched film and episode: a place to resume, not watched. */
    @Test public void aPartWatchedRowHasAPlaceAndIsNotWatched() throws Exception {
        JSONObject page = new JSONObject("{\"items\":["
                + "{\"id\":\"plex:111\",\"title\":\"Half Film\",\"itemType\":\"leaf\",\"type\":\"movie\",\"duration\":6000,\"watchProgress\":25,\"watchSeconds\":1500,\"watchedDate\":\"2026-10-01\"},"
                + "{\"id\":\"plex:112\",\"title\":\"Percent Film\",\"itemType\":\"leaf\",\"type\":\"movie\",\"duration\":6000,\"watchProgress\":50}]}");
        List<MediaNode> films = BrowseTree.fromVideoList(page, "plex:library/sections/3/all", "library-movies", backend).nodes;
        JSONObject a = films.get(0).toJson(), b = films.get(1).toJson();
        assertFalse(a.getBoolean("watched"));
        assertEquals(1500, a.getLong("resumeSec"));
        assertFalse(b.getBoolean("watched"));
        assertEquals(3000, b.getLong("resumeSec"));
    }

    @Test public void aSeasonWithNoIndexOrNumberInItsTitleHasNoSeasonFact() throws Exception {
        JSONObject page = new JSONObject("{\"items\":[{\"id\":\"plex:305\",\"title\":\"Specials\",\"itemType\":\"container\",\"type\":\"season\",\"childCount\":4}]}");
        assertFalse(BrowseTree.fromVideoList(page, "plex:200", "show", backend).nodes.get(0).toJson().has("season"));
    }

    @Test public void aSeasonListsEpisodesThatPlayFromTheirSeason() throws Exception {
        JSONObject page = new JSONObject("{\"total\":2,\"items\":["
                + "{\"id\":\"plex:401\",\"title\":\"First Episode\",\"itemType\":\"leaf\",\"type\":\"episode\",\"parentIndex\":1,\"itemIndex\":1,"
                + "\"duration\":2520,\"grandparentTitle\":\"Sample Show\",\"play\":{\"contentId\":\"plex:401\"},\"watchProgress\":96,\"watchSeconds\":2400},"
                + "{\"id\":\"plex:402\",\"title\":\"Second Episode\",\"itemType\":\"leaf\",\"type\":\"episode\",\"parentIndex\":1,\"itemIndex\":2,"
                + "\"duration\":2400,\"grandparentTitle\":\"Sample Show\",\"play\":{\"contentId\":\"plex:402\"}}]}");
        List<MediaNode> eps = BrowseTree.fromVideoList(page, "plex:301", "season", backend).nodes;
        assertEquals("p:plex:401|plex:301", eps.get(0).id);
        assertEquals("S1 E1 \u00b7 42 min \u00b7 Watched", eps.get(0).subtitle);
        assertEquals("S1 E2 \u00b7 40 min", eps.get(1).subtitle);
        JSONObject json = eps.get(0).toJson();
        assertEquals("episode", json.getString("kind"));
        assertEquals("Sample Show", json.getString("show"));
        assertEquals(1, json.getInt("episode"));
        assertTrue(json.getBoolean("watched"));
        assertEquals("S1 E1, First Episode, 42 min, watched", json.getString("spoken"));
    }

    @Test public void aVideoRowWithoutATitleOrAValidIdIsLeftOut() throws Exception {
        JSONObject page = new JSONObject("{\"items\":["
                + "{\"id\":\"plex:1\",\"title\":\"\",\"type\":\"movie\",\"itemType\":\"leaf\"},"
                + "{\"id\":\"../x\",\"title\":\"Bad\",\"type\":\"movie\",\"itemType\":\"leaf\"},"
                + "{\"title\":\"No id\",\"type\":\"movie\"}]}");
        BrowseTree.Level level = BrowseTree.fromVideoList(page, "plex:library/sections/3/all", "library-movies", backend);
        assertTrue(level.nodes.isEmpty());
        assertEquals(3, level.received);
        assertEquals(-1, level.total);
        assertTrue(BrowseTree.fromVideoList(null, "plex:1", "show", backend).nodes.isEmpty());
    }

    @Test public void aLongVideoLevelPagesLikeAnyOther() throws Exception {
        org.json.JSONArray items = new org.json.JSONArray();
        for (int i = 0; i < 50; i++) items.put(new JSONObject().put("id", "plex:" + (500 + i)).put("title", "Film " + i)
                .put("type", "movie").put("itemType", "leaf"));
        BrowseTree.Level level = BrowseTree.fromVideoList(new JSONObject().put("total", 120).put("items", items), "plex:library/sections/3/all", "library-movies", backend);
        List<MediaNode> page = BrowseTree.paged(level, "plex:library/sections/3/all", 0, 50);
        assertEquals(51, page.size());
        assertEquals("m:50|plex:library/sections/3/all", page.get(50).id);
    }

    /** A playing share's picture comes through a backend path (the thumbnail route), so notification, lock screen and mini player can load it. */
    @Test public void aSharesThumbnailPathOnTheBackendIsAnHttpsCover() throws Exception {
        assertEquals("https://kiosk.example/api/v1/share/jobs/s0123456789ab/thumbnail", BrowseTree.art(backend, "/api/v1/share/jobs/s0123456789ab/thumbnail"));
        assertNull("a link to another host is not the backend's", BrowseTree.art(backend, "https://img.example/t.jpg"));
        JSONObject item = new JSONObject("{\"contentId\":\"share:s0123456789ab\",\"title\":\"A shared video\",\"mediaType\":\"video\","
                + "\"format\":\"video\",\"mediaUrl\":\"/api/v1/share/jobs/s0123456789ab/media\",\"thumbnail\":\"/api/v1/share/jobs/s0123456789ab/thumbnail\"}");
        Track t = QueueMapper.fromItem(item, backend, "s");
        assertNotNull(t);
        assertEquals("https://kiosk.example/api/v1/share/jobs/s0123456789ab/thumbnail", t.artUrl);
        assertTrue(t.toJson().getString("artUrl").endsWith("/thumbnail"));
    }

    /** The car (readalong spec 10.7): a talk plays though it is a video; a snippet by words is for reading, not the car; a reference leads. */
    @Test public void carSearchAdmitsTalksButNotTextSnippetsAndPutsAReferenceFirst() throws Exception {
        org.json.JSONObject r = new org.json.JSONObject("{\"items\":[" +
            "{\"id\":\"talk:a/b/1\",\"title\":\"T\",\"mediaType\":\"video\",\"mediaUrl\":\"/t.mp4\",\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}," +
            "{\"id\":\"plex:9\",\"title\":\"F\",\"mediaType\":\"video\",\"mediaUrl\":\"/f\"}," +
            "{\"id\":\"readalong:scripture/x/1\",\"title\":\"A\",\"mediaType\":\"audio\",\"mediaUrl\":\"/a\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"phrase\"}}}," +
            "{\"id\":\"readalong:scripture/x/3\",\"title\":\"W\",\"mediaType\":\"audio\",\"mediaUrl\":\"/w\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"words\"}}}," +
            "{\"id\":\"singalong:primary/2\",\"title\":\"P\",\"mediaType\":\"audio\",\"mediaUrl\":\"/p\",\"metadata\":{\"textKind\":\"hymn\"}}," +
            "{\"id\":\"talk:a/b/2\",\"title\":\"No stream\",\"mediaType\":\"video\",\"metadata\":{\"textKind\":\"talk\"}}," +
            "{\"id\":\"readalong:scripture/x/2\",\"title\":\"Alma 32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/b\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\"}}}]}");
        List<MediaNode> nodes = BrowseTree.fromSearch(r, backend, 10);
        assertEquals(2, nodes.size());
        assertTrue(nodes.get(0).id.contains("readalong:scripture/x/2"));
        assertTrue(nodes.get(1).id.contains("talk:a/b/1"));
        assertEquals("p:readalong:scripture/x/2", BrowseTree.best(nodes));
    }

    /** Home's speaker row (a list of their talks) is a container the car can open. */
    @Test public void carSearchKeepsASpeakersListOfTalks() throws Exception {
        org.json.JSONObject r = new org.json.JSONObject("{\"items\":[{\"id\":\"text:talk/speaker/gary-e-stevenson\",\"title\":\"Gary E. Stevenson\",\"itemType\":\"container\",\"type\":\"speaker\","
            + "\"metadata\":{\"type\":\"speaker\",\"textKind\":\"talk\",\"talks\":2,\"match\":{\"kind\":\"name\",\"field\":\"speaker\"}}}]}");
        List<MediaNode> nodes = BrowseTree.fromSearch(r, backend, 10);
        assertEquals(1, nodes.size());
        assertEquals("c:text:talk/speaker/gary-e-stevenson", nodes.get(0).id);
        assertTrue(nodes.get(0).browsable);
    }

    /** A reference found past the limit still leads: the list is cut after it is put first. */
    @Test public void aReferencePastTheLimitStillLeads() throws Exception {
        StringBuilder s = new StringBuilder("{\"items\":[");
        for (int i = 0; i < 5; i++) s.append("{\"id\":\"plex:").append(i).append("\",\"title\":\"T\",\"itemType\":\"container\"},");
        s.append("{\"id\":\"readalong:scripture/x/2\",\"title\":\"Alma 32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/b\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\"}}}]}");
        List<MediaNode> nodes = BrowseTree.fromSearch(new org.json.JSONObject(s.toString()), backend, 3);
        assertEquals(3, nodes.size());
        assertEquals("p:readalong:scripture/x/2", nodes.get(0).id);
    }
}
