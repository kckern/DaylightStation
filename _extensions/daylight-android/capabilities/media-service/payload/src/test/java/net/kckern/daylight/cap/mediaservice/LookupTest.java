package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;

public class LookupTest {
    private static JSONObject item(String id, String itemType, String type, String library, String title) throws Exception {
        JSONObject meta = new JSONObject().put("type", type).put("librarySectionTitle", library);
        return new JSONObject().put("id", id).put("itemType", itemType).put("metadata", meta).put("title", title);
    }

    /** Home's word on each library (the audio-libraries answer): never the library's title. */
    static final LibraryKinds KINDS;
    static {
        try {
            KINDS = LibraryKinds.of(new JSONObject().put("items", new JSONArray()
                    .put(new JSONObject().put("id", "plex:library/sections/9/all").put("title", "Audiobooks").put("sectionId", "9").put("kind", "books"))
                    .put(new JSONObject().put("id", "plex:library/sections/18/all").put("title", "Education").put("sectionId", "18").put("kind", "talks"))
                    .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("sectionId", "5").put("kind", "music"))));
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    /** Books are albums in a book library; video containers never show; tracks need a stream. */
    @Test public void searchResultsAreGroupedAndAudioOnly() throws Exception {
        JSONArray items = new JSONArray()
                .put(item("plex:1", "container", "album", "Audiobooks", "Consolations"))
                .put(item("plex:2", "container", "album", "Music", "Abbey Road"))
                .put(item("plex:3", "container", "artist", "Audiobooks", "David Whyte"))
                .put(item("plex:4", "container", "show", "TV Shows", "A show"))
                .put(item("plex:5", "leaf", "track", "Music", "Come Together").put("mediaType", "audio").put("mediaUrl", "/x"))
                .put(item("plex:6", "leaf", "movie", "Movies", "A film").put("mediaType", "video").put("mediaUrl", "/y"));
        JSONObject out = Lookup.groups(new JSONObject().put("items", items), null, 5, KINDS);
        JSONArray groups = out.getJSONArray("groups");
        assertEquals(3, groups.length());
        // The author is in Books with the book: Artists is music only.
        assertEquals("books", groups.getJSONObject(0).getString("key"));
        assertEquals("c:plex:1", groups.getJSONObject(0).getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("book", groups.getJSONObject(0).getJSONArray("items").getJSONObject(0).getString("kind"));
        assertEquals("author", groups.getJSONObject(0).getJSONArray("items").getJSONObject(1).getString("kind"));
        assertEquals("albums", groups.getJSONObject(1).getString("key"));
        assertEquals("tracks", groups.getJSONObject(2).getString("key"));
        assertEquals("p:plex:5", groups.getJSONObject(2).getJSONArray("items").getJSONObject(0).getString("id"));
        assertFalse(out.toString().contains("plex:4"));
        assertFalse(out.toString().contains("plex:6"));
    }

    @Test public void aGroupStopsAtItsLimitAndCountsTheRest() throws Exception {
        JSONArray items = new JSONArray();
        for (int i = 0; i < 8; i++) items.put(item("plex:" + i, "container", "album", "Music", "A" + i));
        JSONObject g = Lookup.groups(new JSONObject().put("items", items), null, 5, KINDS).getJSONArray("groups").getJSONObject(0);
        assertEquals(5, g.getJSONArray("items").length());
        assertEquals(3, g.getInt("more"));
    }

    @Test public void theLibraryIsTheAudioLibrariesThenTheListSources() throws Exception {
        JSONObject plex = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/6/all").put("title", "Movies").put("type", "movie"))
                .put(new JSONObject().put("id", "plex:library/sections/9/all").put("title", "Audiobooks").put("type", "artist"))
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("type", "artist")));
        JSONObject sources = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:playlists").put("title", "Plex")));
        JSONArray root = Lookup.libraryRoot(plex, sources, LibraryKinds.legacy());
        assertEquals(3, root.length());
        assertEquals("Audiobooks", root.getJSONObject(0).getString("title"));
        assertEquals("library-books", root.getJSONObject(0).getString("kind"));
        assertEquals("c:plex:library/sections/9/all", root.getJSONObject(0).getString("id"));
        assertEquals("library", root.getJSONObject(1).getString("kind"));
        assertEquals("Playlists", root.getJSONObject(2).getString("title"));
    }

    /** Offline, search answers from what is kept: every word must be in the title. */
    @Test public void offlineSearchFindsKeptCollectionsByEveryWord() throws Exception {
        JSONObject out = Lookup.offline(Arrays.asList(
                new JSONObject().put("contentId", "plex:1").put("title", "The Consolation of Philosophy"),
                new JSONObject().put("contentId", "plex:2").put("title", "Abbey Road")), "consolation philosophy");
        assertTrue(out.getBoolean("offline"));
        JSONArray hits = out.getJSONArray("groups").getJSONObject(0).getJSONArray("items");
        assertEquals(1, hits.length());
        assertEquals("c:plex:1", hits.getJSONObject(0).getString("id"));
        assertEquals(0, Lookup.offline(Arrays.asList(new JSONObject().put("contentId", "plex:2").put("title", "Abbey Road")), "zz").getJSONArray("groups").length());
    }

    /** "Boethius" finds the author; their books lead the Books group. */
    @Test public void anAuthorsBooksLeadTheBooksGroup() throws Exception {
        JSONObject search = new JSONObject().put("items", new JSONArray()
                .put(item("plex:727118", "container", "artist", "Audiobooks", "Boethius"))
                .put(item("plex:9", "container", "artist", "Music", "A band")));
        java.util.List<String[]> authors = Lookup.authors(search, 2, KINDS);
        assertEquals(1, authors.size());
        assertEquals("plex:727118", authors.get(0)[0]);
        JSONObject body = Lookup.groups(search, null, 5, KINDS);
        JSONObject children = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:727119").put("title", "The Consolation of Philosophy").put("itemType", "container"))
                .put(new JSONObject().put("id", "plex:5").put("title", "A track").put("itemType", "leaf")));
        Lookup.prependBooks(body, Lookup.booksOf(children, "Boethius", null, 8));
        JSONObject first = body.getJSONArray("groups").getJSONObject(0);
        assertEquals("books", first.getString("key"));
        // The book first, then the author's own row (an author is in Books, not Artists).
        assertEquals(2, first.getJSONArray("items").length());
        assertEquals("c:plex:727119", first.getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("author", first.getJSONArray("items").getJSONObject(1).getString("kind"));
        assertEquals("Boethius", first.getJSONArray("items").getJSONObject(0).getString("subtitle"));
    }

    /** Now playing's lines open pages: a track's album and artist from its info. */
    @Test public void aTracksParentsComeFromItsInfo() throws Exception {
        JSONObject info = new JSONObject().put("contentId", "plex:731397").put("metadata", new JSONObject()
                .put("albumId", "731396").put("artistId", "731395").put("album", "Consolations").put("artist", "David Whyte")
                .put("librarySectionTitle", "Audiobooks"));
        JSONObject p = Lookup.parents(info, KINDS);
        assertEquals("c:plex:731396", p.getJSONObject("album").getString("id"));
        assertEquals("book", p.getJSONObject("album").getString("kind"));
        assertEquals("c:plex:731395", p.getJSONObject("artist").getString("id"));
        assertEquals("author", p.getJSONObject("artist").getString("kind"));
        assertEquals(0, Lookup.parents(new JSONObject(), KINDS).length());
    }

    @Test public void progressComesFromTheRecentList() throws Exception {
        JSONObject recent = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("contentId", "plex:1").put("playhead", 600).put("duration", 3600))
                .put(new JSONObject().put("contentId", "plex:1").put("playhead", 10).put("duration", 3600))
                .put(new JSONObject().put("contentId", "plex:2").put("playhead", 5).put("duration", 60)));
        JSONObject p = Lookup.progress(recent, new java.util.HashSet<>(Arrays.asList("plex:1")));
        assertEquals(1, p.length());
        assertEquals(600, p.getJSONObject("plex:1").getLong("playhead"));
    }

    /** The kinds are home's: a library titled like a book library is music unless home says otherwise. */
    @Test public void theKindIsHomesNotTheTitles() throws Exception {
        LibraryKinds home = LibraryKinds.of(new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/11/all").put("title", "Children\u2019s Stories").put("kind", "music"))
                .put(new JSONObject().put("id", "plex:library/sections/16/all").put("title", "Speech").put("kind", "talks"))));
        assertEquals("music", home.of("Children\u2019s Stories", "11"));
        assertEquals("talks", home.of("Speech", null));
        assertEquals("talks", home.of("Renamed", "16"));
        assertEquals("music", home.of("Unknown library", null));
        // Only a home without the route falls back to the old title rule.
        assertEquals("books", LibraryKinds.legacy().of("Audiobooks", null));
        assertFalse(LibraryKinds.legacy().fromHome);
    }

    /** Home's audio libraries make the first level with their kinds. */
    @Test public void theLibraryLevelTakesHomesKinds() throws Exception {
        JSONObject libs = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/9/all").put("title", "Audiobooks").put("kind", "books"))
                .put(new JSONObject().put("id", "plex:library/sections/18/all").put("title", "Education").put("kind", "talks"))
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("kind", "music")));
        JSONArray root = Lookup.libraryRoot(libs, new JSONObject(), KINDS);
        assertEquals("library-books", root.getJSONObject(0).getString("kind"));
        assertEquals("library-talks", root.getJSONObject(1).getString("kind"));
        assertEquals("library", root.getJSONObject(2).getString("kind"));
    }

    /** "Snakes, Very Short Introductions" is a lecture: under Talks and courses, never Tracks. */
    @Test public void aLectureIsUnderTalksAndABookPartUnderBooks() throws Exception {
        JSONArray items = new JSONArray()
                .put(item("plex:40", "leaf", "track", "Education", "Snakes, Very Short Introductions").put("mediaType", "audio").put("mediaUrl", "/a"))
                .put(item("plex:41", "leaf", "track", "Audiobooks", "Part 3").put("mediaType", "audio").put("mediaUrl", "/b"))
                .put(item("plex:42", "container", "album", "Education", "A course"))
                .put(item("plex:43", "leaf", "track", "Music", "A song").put("mediaType", "audio").put("mediaUrl", "/c"));
        JSONArray groups = Lookup.groups(new JSONObject().put("items", items), null, 5, KINDS).getJSONArray("groups");
        assertEquals("books", groups.getJSONObject(0).getString("key"));
        assertEquals("part", groups.getJSONObject(0).getJSONArray("items").getJSONObject(0).getString("kind"));
        assertEquals("talks", groups.getJSONObject(1).getString("key"));
        assertEquals("Talks and courses", groups.getJSONObject(1).getString("title"));
        assertEquals("lecture", groups.getJSONObject(1).getJSONArray("items").getJSONObject(0).getString("kind"));
        assertEquals("series", groups.getJSONObject(1).getJSONArray("items").getJSONObject(1).getString("kind"));
        assertEquals("tracks", groups.getJSONObject(2).getString("key"));
        assertEquals(1, groups.getJSONObject(2).getJSONArray("items").length());
        assertEquals("plex:43", groups.getJSONObject(2).getJSONArray("items").getJSONObject(0).getString("contentId"));
    }

    @Test public void offlineSearchReadsAnAmpersandAsAnd() throws Exception {
        JSONObject out = Lookup.offline(Arrays.asList(new JSONObject().put("contentId", "plex:7").put("title", "Snakes & Arrows")),
                "Snakes and Arrows");
        assertEquals(1, out.getJSONArray("groups").length());
        assertEquals(Arrays.asList("snakes", "and", "arrows"), Lookup.foldWords("Snakes  &  Arrows"));
    }

    @Test public void videoLibrariesComeFromThePlexSectionTypeInHomesOrder() throws Exception {
        JSONObject libs = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/3/all").put("title", "Films").put("type", "movie"))
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("type", "artist"))
                .put(new JSONObject().put("id", "plex:library/sections/4/all").put("title", "Series").put("metadata", new JSONObject().put("type", "show")))
                .put(new JSONObject().put("id", "plex:library/sections/6/all").put("title", "Pictures").put("type", "photo"))
                .put(new JSONObject().put("id", "plex:library/sections/7/all").put("title", "").put("type", "movie")));
        JSONArray video = Lookup.videoLibraries(libs, "phone");
        assertEquals(2, video.length());
        assertEquals("library-movies", video.getJSONObject(0).getString("kind"));
        assertEquals("c:plex:library/sections/3/all", video.getJSONObject(0).getString("id"));
        assertEquals("library-shows", video.getJSONObject(1).getString("kind"));
        assertEquals(0, Lookup.videoLibraries(libs, "car").length());
        assertEquals(0, Lookup.videoLibraries(null, "phone").length());
    }

    @Test public void videoLibrariesGoBeforeTheListSources() throws Exception {
        JSONArray root = new JSONArray().put(new JSONObject().put("kind", "library")).put(new JSONObject().put("kind", "lists"));
        JSONArray video = new JSONArray().put(new JSONObject().put("kind", "library-movies"));
        JSONArray merged = Lookup.withVideo(root, video);
        assertEquals("library-movies", merged.getJSONObject(1).getString("kind"));
        assertEquals("lists", merged.getJSONObject(2).getString("kind"));
        assertEquals("library-movies", Lookup.withVideo(new JSONArray(), video).getJSONObject(0).getString("kind"));
    }

    // ── video in the phone's search (Phase B3) ──────────────────────────────────

    /** What Plex's hub search gives for a film and a show: a ListableItem with metadata type, year and library, no stream. */
    private static JSONObject film(String id, String title, String year) throws Exception {
        JSONObject f = item(id, "leaf", "movie", "Films", title);
        f.getJSONObject("metadata").put("year", year);
        return f;
    }

    private static JSONObject searchWith(JSONObject... items) throws Exception {
        JSONArray a = new JSONArray();
        for (JSONObject i : items) a.put(i);
        return new JSONObject().put("items", a);
    }

    @Test public void thePhoneFindsAFilmByItsTitle() throws Exception {
        JSONObject out = Lookup.groups(searchWith(film("plex:101", "Sample Film", "2011")), null, 5, KINDS, "phone");
        JSONArray groups = out.getJSONArray("groups");
        assertEquals(1, groups.length());
        assertEquals("movies", groups.getJSONObject(0).getString("key"));
        assertEquals("Movies", groups.getJSONObject(0).getString("title"));
        JSONObject row = groups.getJSONObject(0).getJSONArray("items").getJSONObject(0);
        assertEquals("p:plex:101", row.getString("id"));
        assertEquals("movie", row.getString("kind"));
        assertTrue(row.getBoolean("video"));
        assertEquals("2011 · Films", row.getString("subtitle"));
        assertEquals("Sample Film, 2011", row.getString("spoken"));
        assertFalse(row.getBoolean("browsable"));
    }

    @Test public void aShowOpensItsPageAndEpisodesAndSeasonsAreLeftOut() throws Exception {
        JSONObject show = item("plex:200", "container", "show", "Series", "Sample Show");
        show.getJSONObject("metadata").put("year", "2008");
        JSONObject out = Lookup.groups(searchWith(show, item("plex:301", "container", "season", "Series", "Season 1"),
                item("plex:401", "leaf", "episode", "Series", "Pilot")), null, 5, KINDS, "phone");
        JSONArray groups = out.getJSONArray("groups");
        assertEquals(1, groups.length());
        assertEquals("shows", groups.getJSONObject(0).getString("key"));
        JSONObject row = groups.getJSONObject(0).getJSONArray("items").getJSONObject(0);
        assertEquals("c:plex:200", row.getString("id"));
        assertEquals("show", row.getString("kind"));
        assertTrue(row.getBoolean("browsable"));
        assertEquals("2008 · Series", row.getString("subtitle"));
    }

    @Test public void theCarAndAnUnknownSurfaceNeverGetVideo() throws Exception {
        JSONObject r = searchWith(film("plex:101", "Sample Film", "2011"), item("plex:200", "container", "show", "Series", "Sample Show"));
        assertEquals(0, Lookup.groups(r, null, 5, KINDS, "car").getJSONArray("groups").length());
        assertEquals(0, Lookup.groups(r, null, 5, KINDS, null).getJSONArray("groups").length());
        assertEquals(0, Lookup.groups(r, null, 5, KINDS).getJSONArray("groups").length());
    }

    @Test public void moviesAndShowsComeAfterBooksAndBeforeTheMusicGroups() throws Exception {
        JSONObject r = searchWith(item("plex:2", "container", "album", "Music", "Abbey Road"), film("plex:101", "Sample Film", "2011"),
                item("plex:200", "container", "show", "Series", "Sample Show"), item("plex:1", "container", "album", "Audiobooks", "Consolations"),
                item("plex:18", "container", "album", "Education", "A Course"));
        JSONArray groups = Lookup.groups(r, null, 5, KINDS, "phone").getJSONArray("groups");
        java.util.List<String> keys = new java.util.ArrayList<>();
        for (int i = 0; i < groups.length(); i++) keys.add(groups.getJSONObject(i).getString("key"));
        assertEquals(Arrays.asList("books", "movies", "shows", "talks", "albums"), keys);
    }

    @Test public void theAudioExpectationsAreTheSameOnThePhone() throws Exception {
        JSONArray items = new JSONArray()
                .put(item("plex:1", "container", "album", "Audiobooks", "Consolations"))
                .put(item("plex:5", "leaf", "track", "Music", "Come Together").put("mediaType", "audio").put("mediaUrl", "/x"));
        JSONObject r = new JSONObject().put("items", items);
        assertEquals(Lookup.groups(r, null, 5, KINDS).toString(), Lookup.groups(r, null, 5, KINDS, "phone").toString());
    }

    @Test public void aFilmWithNoYearOrLibraryStillHasARowAndNeverThrows() throws Exception {
        JSONObject bare = new JSONObject().put("id", "plex:9").put("title", "Bare").put("itemType", "leaf").put("metadata", new JSONObject().put("type", "movie"));
        JSONObject row = Lookup.groups(searchWith(bare), null, 5, KINDS, "phone").getJSONArray("groups").getJSONObject(0).getJSONArray("items").getJSONObject(0);
        assertFalse(row.has("subtitle"));
    }

    private static VideoSections videoLibs() throws Exception {
        return VideoSections.of(new JSONObject("{\"items\":["
                + "{\"id\":\"plex:library/sections/3/all\",\"title\":\"Films\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/4/all\",\"title\":\"Series\",\"type\":\"show\"}]}"));
    }

    /** A film in a library the phone does not list (a music video in Music) has no page it can open: it is not offered. */
    @Test public void aFilmInAnUnlistedLibraryIsNotOffered() throws Exception {
        JSONObject r = searchWith(film("plex:101", "Listed", "2011"), item("plex:102", "leaf", "movie", "Music", "A concert"));
        JSONArray rows = Lookup.groups(r, null, 5, KINDS, "phone", videoLibs()).getJSONArray("groups").getJSONObject(0).getJSONArray("items");
        assertEquals(1, rows.length());
        assertEquals("plex:101", rows.getJSONObject(0).getString("contentId"));
    }

    @Test public void withNoLibraryListTheSearchStillOffersFilms() throws Exception {
        JSONObject r = searchWith(item("plex:102", "leaf", "movie", "Music", "A concert"));
        assertEquals(1, Lookup.groups(r, null, 5, KINDS, "phone", null).getJSONArray("groups").length());
    }

    /** Movies and TV Shows lead, whatever Plex's section order or type; the rest follow alphabetically. */
    @Test public void videoLibrariesAreOneSensibleRun() throws Exception {
        JSONObject libs = new JSONObject("{\"items\":["
                + "{\"id\":\"plex:library/sections/9/all\",\"title\":\"Zebra Films\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/3/all\",\"title\":\"Movies\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/4/all\",\"title\":\"Lectures\",\"type\":\"show\"},"
                + "{\"id\":\"plex:library/sections/5/all\",\"title\":\"TV Shows\",\"type\":\"show\"},"
                + "{\"id\":\"plex:library/sections/6/all\",\"title\":\"Fitness\",\"type\":\"show\"}]}");
        JSONArray video = Lookup.videoLibraries(libs, "phone");
        java.util.List<String> titles = new java.util.ArrayList<>();
        for (int i = 0; i < video.length(); i++) titles.add(video.getJSONObject(i).getString("title"));
        assertEquals(Arrays.asList("Movies", "TV Shows", "Fitness", "Lectures", "Zebra Films"), titles);
    }

    // ── text kinds (readalong spec 10.1 to 10.3) ──

    private static JSONObject groupNamed(JSONObject body, String key) throws Exception {
        JSONArray groups = body.getJSONArray("groups");
        for (int g = 0; g < groups.length(); g++) if (key.equals(groups.getJSONObject(g).getString("key"))) return groups.getJSONObject(g);
        return null;
    }

    @Test public void textKindDecidesBeforeTheMediaType() throws Exception {
        assertEquals("chapter", Lookup.kindOf(new JSONObject("{\"mediaType\":\"audio\",\"mediaUrl\":\"/s\",\"metadata\":{\"textKind\":\"scripture\"}}"), KINDS));
        assertEquals("verse", Lookup.kindOf(new JSONObject("{\"mediaType\":\"audio\",\"mediaUrl\":\"/s\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\",\"verse\":\"21\"}}}"), KINDS));
        assertEquals("lecture", Lookup.kindOf(new JSONObject("{\"mediaType\":\"video\",\"mediaUrl\":\"/t.mp4\",\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}"), KINDS));
        assertEquals("hymn", Lookup.kindOf(new JSONObject("{\"mediaType\":\"audio\",\"mediaUrl\":\"/h\",\"metadata\":{\"textKind\":\"hymn\"}}"), KINDS));
        assertEquals("poem", Lookup.kindOf(new JSONObject("{\"mediaType\":\"audio\",\"mediaUrl\":\"/p\",\"metadata\":{\"textKind\":\"poem\"}}"), KINDS));
        assertNull(Lookup.kindOf(new JSONObject("{\"mediaType\":\"video\",\"mediaUrl\":\"/f.mp4\",\"metadata\":{}}"), KINDS));
        // A text item with nothing to play is not offered.
        assertNull(Lookup.kindOf(new JSONObject("{\"mediaType\":\"audio\",\"metadata\":{\"textKind\":\"hymn\"}}"), KINDS));
    }

    /** Home's book row and speaker row are containers: a scripture book's page and a speaker's list. */
    @Test public void aBookAndASpeakerAreContainers() throws Exception {
        assertEquals("scripture-book", Lookup.kindOf(new JSONObject("{\"id\":\"text:scripture/bom/alma\",\"itemType\":\"container\",\"type\":\"book\","
                + "\"metadata\":{\"type\":\"book\",\"textKind\":\"scripture\",\"chapters\":63,\"match\":{\"kind\":\"book\"}}}"), KINDS));
        // Home's speaker row is a list of talks, not a Plex speaker's person page.
        assertEquals("talk-speaker", Lookup.kindOf(new JSONObject("{\"id\":\"text:talk/speaker/gary-e-stevenson\",\"itemType\":\"container\",\"type\":\"speaker\","
                + "\"metadata\":{\"type\":\"speaker\",\"textKind\":\"talk\",\"talks\":2,\"match\":{\"kind\":\"name\",\"field\":\"speaker\"}}}"), KINDS));
        assertEquals("talks", Lookup.groupOfKind("talk-speaker"));
        JSONObject body = Lookup.groups(new JSONObject("{\"items\":[{\"id\":\"text:talk/speaker/gary-e-stevenson\",\"title\":\"Gary E. Stevenson\",\"itemType\":\"container\",\"type\":\"speaker\","
                + "\"metadata\":{\"type\":\"speaker\",\"textKind\":\"talk\",\"talks\":2,\"match\":{\"kind\":\"name\",\"field\":\"speaker\"}}}]}"), null, 5, KINDS, "phone", null);
        JSONObject row = groupNamed(body, "talks").getJSONArray("items").getJSONObject(0);
        assertEquals("talk-speaker", row.getString("kind"));
        assertEquals("c:text:talk/speaker/gary-e-stevenson", row.getString("id"));
        assertTrue(row.getBoolean("browsable"));
    }

    @Test public void textGroupsSitBetweenTalksAndAlbums() {
        assertEquals("scripture", Lookup.groupOfKind("chapter"));
        assertEquals("scripture", Lookup.groupOfKind("verse"));
        assertEquals("scripture", Lookup.groupOfKind("scripture-book"));
        assertEquals("hymns", Lookup.groupOfKind("hymn"));
        assertEquals("hymns", Lookup.groupOfKind("poem"));
        java.util.List<String> g = Arrays.asList(Lookup.GROUPS);
        assertTrue(g.indexOf("talks") < g.indexOf("scripture") && g.indexOf("scripture") < g.indexOf("hymns") && g.indexOf("hymns") < g.indexOf("albums"));
        assertEquals("Scripture", Lookup.GROUP_TITLES[g.indexOf("scripture")]);
        assertEquals("Hymns and poems", Lookup.GROUP_TITLES[g.indexOf("hymns")]);
    }

    @Test public void aReferenceGoesAboveTheGroupsAndIsNotRepeated() throws Exception {
        JSONObject found = new JSONObject("{\"items\":[" +
            "{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/a\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\"}}}," +
            "{\"id\":\"readalong:scripture/bom/sebom/34584\",\"title\":\"Alma 33\",\"mediaType\":\"audio\",\"mediaUrl\":\"/b\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"book\"}}}]}");
        JSONObject body = Lookup.groups(found, null, 5, KINDS, "phone", null);
        JSONObject ref = body.getJSONObject("reference");
        assertEquals("readalong:scripture/bom/sebom/34541", ref.getString("contentId"));
        assertEquals("p:readalong:scripture/bom/sebom/34541", ref.getString("id"));
        assertEquals("chapter", ref.getString("kind"));
        JSONObject scripture = groupNamed(body, "scripture");
        assertEquals(1, scripture.getJSONArray("items").length());
        assertEquals("Alma 33", scripture.getJSONArray("items").getJSONObject(0).getString("title"));
    }

    /** Only the first reference leads; a second is an ordinary row. No reference, no key. */
    @Test public void onlyTheFirstReferenceLeads() throws Exception {
        JSONObject found = new JSONObject("{\"items\":[" +
            "{\"id\":\"readalong:scripture/bom/sebom/1\",\"title\":\"Alma 32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/a\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\"}}}," +
            "{\"id\":\"readalong:scripture/nt/kjvf/2\",\"title\":\"John 3\",\"mediaType\":\"audio\",\"mediaUrl\":\"/b\",\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"reference\"}}}]}");
        JSONObject body = Lookup.groups(found, null, 5, KINDS, "phone", null);
        assertEquals("Alma 32", body.getJSONObject("reference").getString("title"));
        assertEquals("John 3", groupNamed(body, "scripture").getJSONArray("items").getJSONObject(0).getString("title"));
        assertFalse(Lookup.groups(new JSONObject("{\"items\":[]}"), null, 5, KINDS, "phone", null).has("reference"));
    }

    /** A text row carries what B14 draws and opens it at: textKind, match as received, and the hit's block. */
    @Test public void aTextRowCarriesItsKindMatchAndBlock() throws Exception {
        JSONObject found = new JSONObject("{\"items\":[" +
            "{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/a\"," +
            "\"metadata\":{\"textKind\":\"scripture\",\"match\":{\"kind\":\"phrase\",\"verse\":21,\"block\":23,\"snippet\":\"faith is not\"}}}," +
            "{\"id\":\"talk:ldsgc/ldsgc202510/13\",\"title\":\"Blessed Are the Peacemakers\",\"subtitle\":\"Elder Gary E. Stevenson\",\"mediaType\":\"video\",\"mediaUrl\":\"/t\"," +
            "\"metadata\":{\"textKind\":\"talk\",\"picture\":true,\"match\":{\"kind\":\"name\",\"field\":\"title\"}}}," +
            "{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"mediaType\":\"audio\",\"mediaUrl\":\"/h\",\"metadata\":{\"textKind\":\"hymn\"}}]}");
        JSONObject body = Lookup.groups(found, null, 5, KINDS, "phone", null);
        JSONObject verse = groupNamed(body, "scripture").getJSONArray("items").getJSONObject(0);
        assertEquals("verse", verse.getString("kind"));
        assertEquals("scripture", verse.getString("textKind"));
        assertEquals("phrase", verse.getJSONObject("match").getString("kind"));
        assertEquals(23, verse.getInt("block"));
        JSONObject talk = groupNamed(body, "talks").getJSONArray("items").getJSONObject(0);
        assertEquals("lecture", talk.getString("kind"));
        assertEquals("talk", talk.getString("textKind"));
        assertFalse("a talk is never a film", talk.optBoolean("video"));
        assertFalse(talk.has("block"));
        JSONObject hymn = groupNamed(body, "hymns").getJSONArray("items").getJSONObject(0);
        assertEquals("hymn", hymn.getString("textKind"));
        assertFalse(hymn.has("match"));
        assertNull("nothing text is filed under Tracks", groupNamed(body, "tracks"));
    }

    /** A text row carries the facts of its second line (spec 10.2), read from home's item. */
    @Test public void aTextRowCarriesItsLineFacts() throws Exception {
        JSONObject found = new JSONObject("{\"items\":[" +
            "{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"subtitle\":\"Some Success among the Poor\",\"duration\":660," +
            "\"mediaType\":\"audio\",\"mediaUrl\":\"/a\",\"content\":{\"type\":\"verses\",\"data\":[{\"verse\":\"20\",\"text\":\"x\"}," +
            "{\"verse\":\"21\",\"text\":\"¶ And now as I said ｢3｣ concerning faith—/faith is not to have a perfect knowledge ｟lord｠\"}]}," +
            "\"metadata\":{\"textKind\":\"scripture\",\"parentTitle\":\"Book of Mormon\",\"reference\":\"Alma 32\",\"listId\":\"text:scripture/bom/alma\",\"match\":{\"kind\":\"reference\",\"verse\":\"21\",\"block\":24}}}," +
            "{\"id\":\"talk:ldsgc/ldsgc202510/13\",\"title\":\"Blessed Are the Peacemakers\",\"subtitle\":\"Gary E. Stevenson\",\"duration\":780,\"mediaType\":\"video\",\"mediaUrl\":\"/t\"," +
            "\"metadata\":{\"textKind\":\"talk\",\"picture\":true,\"speaker\":\"Elder Gary E. Stevenson\",\"conference\":\"October 2025\",\"parentTitle\":\"October 2025\",\"match\":{\"kind\":\"name\",\"field\":\"title\"}}}," +
            "{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"duration\":240,\"mediaType\":\"audio\",\"mediaUrl\":\"/h\",\"metadata\":{\"textKind\":\"hymn\",\"number\":5,\"listId\":\"text:hymn\"}}," +
            "{\"id\":\"readalong:poetry/remedy/01\",\"title\":\"i thank You God\",\"subtitle\":\"e. e. cummings\",\"duration\":63,\"mediaType\":\"audio\",\"mediaUrl\":\"/p\",\"metadata\":{\"textKind\":\"poem\"}}," +
            "{\"id\":\"text:scripture/bom/alma\",\"title\":\"Alma\",\"itemType\":\"container\",\"type\":\"book\"," +
            "\"metadata\":{\"type\":\"book\",\"textKind\":\"scripture\",\"chapters\":63,\"volumeTitle\":\"Book of Mormon\",\"match\":{\"kind\":\"book\"}}}]}");
        JSONObject body = Lookup.groups(found, null, 5, KINDS, "phone", null);
        JSONObject verse = body.getJSONObject("reference");
        assertEquals(660, verse.getLong("durationSec"));
        assertEquals("Some Success among the Poor", verse.getString("heading"));
        assertEquals("Book of Mormon", verse.getString("volumeTitle"));
        assertEquals("Alma 32", verse.getString("reference"));
        assertEquals("text:scripture/bom/alma", verse.getString("listId"));
        assertEquals("And now as I said concerning faith— faith is not to have a perfect knowledge LORD", verse.getString("verseText"));
        JSONObject talk = groupNamed(body, "talks").getJSONArray("items").getJSONObject(0);
        assertEquals("Elder Gary E. Stevenson", talk.getString("speaker"));
        assertEquals("October 2025", talk.getString("conference"));
        assertEquals(780, talk.getLong("durationSec"));
        JSONArray hymns = groupNamed(body, "hymns").getJSONArray("items");
        assertEquals(5, hymns.getJSONObject(0).getInt("number"));
        assertFalse("a hymn plays alone", hymns.getJSONObject(0).has("listId"));
        assertFalse("no listId from an older home", talk.has("listId"));
        assertEquals("e. e. cummings", hymns.getJSONObject(1).getString("author"));
        JSONObject book = groupNamed(body, "scripture").getJSONArray("items").getJSONObject(0);
        assertEquals("scripture-book", book.getString("kind"));
        assertEquals(63, book.getInt("chapters"));
        assertEquals("Book of Mormon", book.getString("volumeTitle"));
        assertFalse(book.has("durationSec"));
    }

    /** Home sends Primary songs to everyone; the phone lists hymns only (singalong:hymn/…). */
    @Test public void onlyHymnsAmongSingalongSongs() throws Exception {
        JSONObject found = new JSONObject("{\"items\":[" +
            "{\"id\":\"singalong:primary/2\",\"title\":\"I Am a Child of God\",\"mediaType\":\"audio\",\"mediaUrl\":\"/p\",\"metadata\":{\"textKind\":\"hymn\"}}," +
            "{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"mediaType\":\"audio\",\"mediaUrl\":\"/h\",\"metadata\":{\"textKind\":\"hymn\"}}]}");
        JSONArray rows = groupNamed(Lookup.groups(found, null, 5, KINDS, "phone", null), "hymns").getJSONArray("items");
        assertEquals(1, rows.length());
        assertEquals("singalong:hymn/5", rows.getJSONObject(0).getString("contentId"));
        assertFalse(Lookup.listed("singalong:primary/2"));
        assertTrue(Lookup.listed("singalong:hymn/5"));
        assertTrue(Lookup.listed("plex:1"));
    }

    // ── offline search over kept texts (readalong B15, spec 10.6) ──

    private static java.util.List<JSONObject> keptTexts() throws Exception {
        return Arrays.asList(
                new JSONObject("{\"contentId\":\"text:scripture/bom/alma\",\"title\":\"Alma\",\"tracks\":[{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"textKind\":\"scripture\",\"durationMs\":635000},{\"id\":\"readalong:scripture/bom/sebom/34500\",\"title\":\"Alma 3\",\"textKind\":\"scripture\"}]}"),
                new JSONObject("{\"contentId\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"tracks\":[{\"id\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"artist\":\"Elder Gary E. Stevenson\",\"textKind\":\"talk\",\"listId\":\"text:talk/a/b\"}]}"),
                new JSONObject("{\"contentId\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"tracks\":[{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"textKind\":\"hymn\"}]}"),
                new JSONObject("{\"contentId\":\"singalong:hymn/50\",\"title\":\"Come, Ye Children\",\"tracks\":[{\"id\":\"singalong:hymn/50\",\"title\":\"Come, Ye Children\",\"textKind\":\"hymn\"}]}"));
    }

    private static final KeptTextSource TEXTS = id -> id.equals("readalong:scripture/bom/sebom/34541") ? TextFixtures.alma32()
            : id.equals("talk:a/b/12") ? TextFixtures.talk() : null;

    private static JSONArray rows(JSONObject body) throws Exception {
        JSONArray groups = body.getJSONArray("groups");
        return groups.length() == 0 ? new JSONArray() : groups.getJSONObject(0).getJSONArray("items");
    }

    private static JSONObject first(JSONObject body) throws Exception { return rows(body).getJSONObject(0); }

    @Test public void offlineMatchesKeptTextByReferenceSpeakerNumberAndWords() throws Exception {
        java.util.List<JSONObject> kept = Arrays.asList(
            new JSONObject("{\"contentId\":\"text:scripture/bom/alma\",\"title\":\"Alma\",\"tracks\":[{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"textKind\":\"scripture\"}]}"),
            new JSONObject("{\"contentId\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"tracks\":[{\"id\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"artist\":\"Elder Gary E. Stevenson\",\"textKind\":\"talk\"}]}"),
            new JSONObject("{\"contentId\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"tracks\":[{\"id\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"textKind\":\"hymn\"}]}"));
        KeptTextSource texts = id -> id.equals("readalong:scripture/bom/sebom/34541") ? TextFixtures.alma32() : null;
        assertEquals("readalong:scripture/bom/sebom/34541", first(Lookup.offline(kept, "alma 32", texts)).getString("contentId"));
        assertEquals("talk:a/b/12", first(Lookup.offline(kept, "stevenson", texts)).getString("contentId"));
        assertEquals("singalong:hymn/5", first(Lookup.offline(kept, "hymn 5", texts)).getString("contentId"));
        JSONObject hit = first(Lookup.offline(kept, "concerning faith", texts));
        assertEquals(4, hit.getInt("block"));
        assertEquals(0, rows(Lookup.offline(kept, "alma 40", texts)).length());
    }

    /** A kept chapter found by its reference is a row as online: textKind, match, the book it plays in, the line's facts. */
    @Test public void offlineReferenceRowCarriesWhatAnOnlineRowCarries() throws Exception {
        JSONObject body = Lookup.offline(keptTexts(), "Alma 32", TEXTS);
        assertTrue(body.getBoolean("offline"));
        assertEquals("On this phone", body.getJSONArray("groups").getJSONObject(0).getString("title"));
        JSONArray rows = rows(body);
        assertEquals(1, rows.length());   // never Alma 3 ("3" is a whole number, not a prefix)
        JSONObject r = rows.getJSONObject(0);
        assertEquals("p:readalong:scripture/bom/sebom/34541", r.getString("id"));
        assertEquals("chapter", r.getString("kind"));
        assertEquals("scripture", r.getString("textKind"));
        assertEquals("reference", r.getJSONObject("match").getString("kind"));
        assertEquals("text:scripture/bom/alma", r.getString("listId"));
        assertEquals("Book of Mormon", r.getString("volumeTitle"));
        assertEquals("Alma 32", r.getString("reference"));
        assertEquals(635, r.getLong("durationSec"));
        assertFalse(r.getBoolean("browsable"));
        assertTrue(r.getBoolean("playable"));
    }

    /** "alma 32:21" opens the kept chapter at verse 21: a verse row with its block and words. */
    @Test public void offlineVerseReferenceFindsTheVerseBlock() throws Exception {
        JSONObject r = first(Lookup.offline(keptTexts(), "alma 32:21", TEXTS));
        assertEquals("verse", r.getString("kind"));
        assertEquals(4, r.getInt("block"));
        assertEquals("21", r.getJSONObject("match").getString("verse"));
        assertEquals(4, r.getJSONObject("match").getInt("block"));
        assertEquals("reference", r.getJSONObject("match").getString("kind"));
        assertTrue(r.getString("verseText").startsWith("And now as I said concerning faith"));
        // The reference parses but the chapter is not kept: nothing.
        assertEquals(0, rows(Lookup.offline(keptTexts(), "alma 40:2", TEXTS)).length());
    }

    /** A book's row covers its chapters by name: "alma" is the kept book, not every chapter in it. */
    @Test public void offlineBookNameIsTheBookNotEveryChapter() throws Exception {
        JSONArray rows = rows(Lookup.offline(keptTexts(), "alma", TEXTS));
        assertEquals(1, rows.length());
        assertEquals("c:text:scripture/bom/alma", rows.getJSONObject(0).getString("id"));
    }

    /** "hymn 5" is hymn 5, never 50; "5" alone is a number too. */
    @Test public void offlineHymnNumberIsWhole() throws Exception {
        JSONArray rows = rows(Lookup.offline(keptTexts(), "hymn 5", TEXTS));
        assertEquals(1, rows.length());
        JSONObject r = rows.getJSONObject(0);
        assertEquals("hymn", r.getString("kind"));
        assertEquals(5, r.getInt("number"));
        assertFalse(r.has("listId"));   // a hymn plays alone
        assertEquals("singalong:hymn/5", first(Lookup.offline(keptTexts(), "5", TEXTS)).getString("contentId"));
    }

    /** A talk by its speaker: one row, not the kept collection again; the talk's facts for its line. */
    @Test public void offlineTalkBySpeakerIsOneRowWithItsFacts() throws Exception {
        JSONArray rows = rows(Lookup.offline(keptTexts(), "Stevenson", TEXTS));
        assertEquals(1, rows.length());
        JSONObject r = rows.getJSONObject(0);
        assertEquals("lecture", r.getString("kind"));
        assertEquals("Elder Gary E. Stevenson", r.getString("speaker"));
        assertEquals("October 2025", r.getString("conference"));
        assertEquals("text:talk/a/b", r.getString("listId"));
        assertEquals("name", r.getJSONObject("match").getString("kind"));
    }

    /** One word never searches the text (spec 10.4); two or more: every word in one block, the phrase first. */
    @Test public void offlineWordsInTheTextNeedTwoWordsAndRankPhraseFirst() throws Exception {
        assertEquals(0, rows(Lookup.offline(keptTexts(), "peacemaking", TEXTS)).length());
        JSONArray rows = rows(Lookup.offline(keptTexts(), "faith & hope", TEXTS));
        // The talk's phrase ("faith and hope", block 2) before the chapter's scattered words (verse 21).
        assertEquals(2, rows.length());
        JSONObject talk = rows.getJSONObject(0), verse = rows.getJSONObject(1);
        assertEquals("talk:a/b/12", talk.getString("contentId"));
        assertEquals("phrase", talk.getJSONObject("match").getString("kind"));
        assertEquals(2, talk.getInt("block"));
        assertEquals("Peacemaking needs faith and hope in Christ.", talk.getJSONObject("match").getString("snippet"));
        assertEquals("verse", verse.getString("kind"));
        assertEquals("words", verse.getJSONObject("match").getString("kind"));
        assertEquals("21", verse.getJSONObject("match").getString("verse"));
        assertEquals(4, verse.getInt("block"));
    }

    /** Name hits come before text hits: "stevenson faith" is nobody's name, "peacemakers blessed" is a title. */
    @Test public void offlineNameHitsBeforeTextHits() throws Exception {
        java.util.List<JSONObject> kept = new java.util.ArrayList<>(keptTexts());
        // A kept hymn titled with the words a talk paragraph also holds.
        kept.add(0, new JSONObject("{\"contentId\":\"singalong:hymn/9\",\"title\":\"Faith and Hope\",\"tracks\":[{\"id\":\"singalong:hymn/9\",\"title\":\"Faith and Hope\",\"textKind\":\"hymn\"}]}"));
        kept.add(1, new JSONObject("{\"contentId\":\"text:poem/x\",\"title\":\"Poems\",\"tracks\":[{\"id\":\"readalong:poetry/x/01\",\"title\":\"A Poem\",\"textKind\":\"poem\",\"artist\":\"Faith Hope\"}]}"));
        JSONArray rows = rows(Lookup.offline(kept, "faith hope", TEXTS));
        assertEquals("singalong:hymn/9", rows.getJSONObject(0).getString("contentId"));
        assertEquals("readalong:poetry/x/01", rows.getJSONObject(1).getString("contentId"));
        assertEquals("Faith Hope", rows.getJSONObject(1).getString("author"));
        assertEquals("text:poem/x", rows.getJSONObject(1).getString("listId"));
        // Then the words in the kept texts, in kept order: Alma 32's verse 21, the talk's paragraph.
        assertEquals("readalong:scripture/bom/sebom/34541", rows.getJSONObject(2).getString("contentId"));
        assertEquals("talk:a/b/12", rows.getJSONObject(3).getString("contentId"));
        assertEquals(1, rows.getJSONObject(3).getInt("block"));
    }

    /** No kept texts to read (the old overload): names only, and a missing or broken text never fails the search. */
    @Test public void offlineWithoutTextsStillFindsNames() throws Exception {
        assertEquals("talk:a/b/12", first(Lookup.offline(keptTexts(), "stevenson")).getString("contentId"));
        KeptTextSource broken = id -> { throw new IllegalStateException("unreadable"); };
        assertEquals("singalong:hymn/5", first(Lookup.offline(keptTexts(), "hymn 5", broken)).getString("contentId"));
        assertEquals(0, rows(Lookup.offline(keptTexts(), "concerning faith", broken)).length());
    }

    /** The kept file's wrapper ({id, etag, text, savedAt}) reads as its text. */
    @Test public void offlineReadsTheKeptWrapper() throws Exception {
        KeptTextSource wrapped = id -> {
            JSONObject t = TEXTS.text(id);
            try { return t == null ? null : new JSONObject().put("id", id).put("etag", "\"e\"").put("text", t).put("savedAt", 1); }
            catch (Exception e) { throw new IllegalStateException(e); }
        };
        assertEquals(4, first(Lookup.offline(keptTexts(), "concerning faith", wrapped)).getInt("block"));
    }

    /** Words fold as home's TextIndex.foldWords (values from the backend, 2026-12-01). */
    @Test public void foldWordsMatchesHome() {
        assertEquals(Arrays.asList("zions", "camp", "and", "the", "saints"), Lookup.foldWords("Zion’s Camp & the Saints"));
        assertEquals(Arrays.asList("rock", "and", "roll", "its", "obriens"), Lookup.foldWords("Rock&Roll—it's  O'Brien's!"));
        assertEquals(Arrays.asList("ünïcode", "ëlders", "1830", "d", "and", "c", "4"),
                Lookup.foldWords("Ünïcode Ëlders, 1830: D&C 4"));
        assertTrue(Lookup.foldWords("  ").isEmpty());
    }

    /** Snippets cut as home's TextIndex.snippetOf (values from the backend, 2026-12-01). */
    @Test public void snippetsMatchHome() {
        String t = TextFixtures.VERSE_21;
        assertEquals("And now as I said concerning faith—faith is not to have a…",
                Lookup.snippetOf(t, Arrays.asList("concerning", "faith"), true));
        assertEquals("…ye have faith ye hope for things which are not seen,…",
                Lookup.snippetOf(t, Arrays.asList("hope", "perfect"), false));
        assertEquals("…knowledge of things; therefore if ye have faith ye…",
                Lookup.snippetOf(t, Arrays.asList("things", "true"), false));
        assertEquals("Short line here", Lookup.snippetOf("Short line here", Arrays.asList("short", "here"), false));
    }

    // ── B15 review: a cache past a realistic keep, the injected clock, the row facts ──

    /** A kept talk alone, its text one paragraph. */
    private static JSONObject keptTalk(int n) throws Exception {
        String id = "talk:ldsgc/ldsgc202510/" + n;
        return new JSONObject().put("contentId", id).put("title", "Talk " + n).put("tracks", new JSONArray()
                .put(new JSONObject().put("id", id).put("title", "Talk " + n).put("textKind", "talk")));
    }

    private static JSONObject talkText(int n, String para) throws Exception {
        return new JSONObject().put("id", "talk:ldsgc/ldsgc202510/" + n).put("kind", "talk").put("title", "Talk " + n)
                .put("byline", "Elder Speaker " + n).put("blocks", new JSONArray().put(new JSONObject().put("t", "para")
                        .put("lines", new JSONArray().put(new JSONObject().put("text", para)))));
    }

    /** A source that counts its file reads; its stamp is the same until {@code stamp} changes. */
    private static final class CountingTexts implements KeptTextSource {
        final java.util.concurrent.atomic.AtomicInteger reads = new java.util.concurrent.atomic.AtomicInteger();
        volatile String stamp = "s1";
        @Override public JSONObject text(String trackId) {
            reads.incrementAndGet();
            try {
                int n = Integer.parseInt(trackId.substring(trackId.lastIndexOf('/') + 1));
                return talkText(n, "Peacemaking needs faith and hope in Christ, talk " + n + ".");
            } catch (Exception e) { throw new IllegalStateException(e); }
        }
        @Override public String stamp(String trackId) { return stamp; }
    }

    /** 250 kept texts (more than D&C and Alma together): the second search reads no file; a changed stamp reads again. */
    @Test public void offlineTextsStayParsedPastARealisticKeep() throws Exception {
        java.util.List<JSONObject> kept = new java.util.ArrayList<>();
        for (int n = 1; n <= 250; n++) kept.add(keptTalk(n));
        CountingTexts texts = new CountingTexts();
        Lookup.TextCache cache = new Lookup.TextCache();
        Lookup.offline(kept, "christ talk", texts, cache, () -> 0L);
        assertTrue(texts.reads.get() >= 250);
        texts.reads.set(0);
        JSONObject again = Lookup.offline(kept, "christ talk", texts, cache, () -> 0L);
        assertEquals(0, texts.reads.get());
        assertEquals(50, rows(again).length());
        texts.stamp = "s2";
        texts.reads.set(0);
        Lookup.offline(kept, "christ talk", texts, cache, () -> 0L);
        assertTrue(texts.reads.get() > 0);
        // Only what is kept is held: a keep that shrinks lets the rest go.
        Lookup.offline(kept.subList(0, 3), "christ talk", texts, cache, () -> 0L);
        assertEquals(3, cache.size());
    }

    /** The budget is the capability's clock: past 400 ms the texts searched so far answer, in kept order, marked cut. */
    @Test public void offlineTextSearchStopsAtTheBudgetOnTheInjectedClock() throws Exception {
        java.util.List<JSONObject> kept = new java.util.ArrayList<>();
        for (int n = 1; n <= 5; n++) kept.add(keptTalk(n));
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong();
        // Each reading of the clock is 150 ms later: the start, text 1 (150), text 2 (300), then 450 is past the budget.
        JSONObject body = Lookup.offline(kept, "faith hope", new CountingTexts(), new Lookup.TextCache(), () -> now.getAndAdd(150));
        JSONArray rows = rows(body);
        assertEquals(2, rows.length());
        assertEquals("talk:ldsgc/ldsgc202510/1", rows.getJSONObject(0).getString("contentId"));
        assertEquals("talk:ldsgc/ldsgc202510/2", rows.getJSONObject(1).getString("contentId"));
        assertTrue(body.getBoolean("textTruncated"));
        assertFalse(Lookup.offline(kept, "faith hope", new CountingTexts(), new Lookup.TextCache(), () -> 0L).has("textTruncated"));
    }

    /** At most 50 rows found by the words; more is marked cut. */
    @Test public void offlineTextRowsStopAtFifty() throws Exception {
        java.util.List<JSONObject> kept = new java.util.ArrayList<>();
        for (int n = 1; n <= 60; n++) kept.add(keptTalk(n));
        JSONObject body = Lookup.offline(kept, "faith and hope", new CountingTexts(), new Lookup.TextCache(), () -> 0L);
        assertEquals(50, rows(body).length());
        assertTrue(body.getBoolean("textTruncated"));
    }

    /** A chapter row's line has its heading, from the kept text's first heading block, as online. */
    @Test public void offlineChapterRowHasItsHeading() throws Exception {
        JSONObject r = first(Lookup.offline(keptTexts(), "alma 32", TEXTS));
        assertEquals("Chapter 32", r.getString("heading"));
    }

    /** A talk's speaker is the kept text's clean byline before the track's artist line. */
    @Test public void offlineTalkSpeakerIsTheKeptByline() throws Exception {
        java.util.List<JSONObject> kept = Arrays.asList(new JSONObject("{\"contentId\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"tracks\":[{\"id\":\"talk:a/b/12\",\"title\":\"Blessed Are the Peacemakers\",\"artist\":\"By Elder Gary E. Stevenson \u2022 Of the Quorum\",\"textKind\":\"talk\"}]}"));
        JSONObject r = first(Lookup.offline(kept, "peacemakers", TEXTS));
        assertEquals("Elder Gary E. Stevenson", r.getString("speaker"));
    }

    /** A collection found by name covers its items: the text pass does not list them again. */
    @Test public void offlineTextPassSkipsACollectionFoundByName() throws Exception {
        java.util.List<JSONObject> kept = Arrays.asList(new JSONObject("{\"contentId\":\"text:scripture/bom/alma\",\"title\":\"Concerning Faith\",\"tracks\":[{\"id\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"textKind\":\"scripture\"}]}"));
        JSONArray rows = rows(Lookup.offline(kept, "concerning faith", TEXTS));
        assertEquals(1, rows.length());
        assertEquals("c:text:scripture/bom/alma", rows.getJSONObject(0).getString("id"));
    }

    /** The snippet's phrase is home's plain join of word patterns ("rock&roll" is not "rock and roll" there): values from TextIndex.mjs. */
    @Test public void snippetPhraseIsHomesPlainJoin() {
        String t = "Some words to pad the start of this line so that it is long, then rock music is loud and good and the rock&roll music plays on and on until the end of the night";
        assertEquals("\u2026it is long, then rock music is loud and good and the\u2026",
                Lookup.snippetOf(t, Lookup.foldWords("rock and roll"), true));
        assertEquals("rock music is loud and good and the rock&roll music",
                Lookup.snippetOf("rock music is loud and good and the rock&roll music", Lookup.foldWords("rock and roll"), true));
    }

    @Test public void aVerseIsCleanedAsHomeReadsIt() {
        assertEquals("And now as I said concerning FAITH is not to have",
                Lookup.cleanVerse("§¶And now as I said｢3｣ concerning｟faith｠ is not/ to_have▼"));
        assertEquals("", Lookup.cleanVerse(null));
        assertEquals("one two", Lookup.cleanVerse("  one ¶ ◄ two  "));
    }

    /** cleanVerse runs once per search row; its patterns are compiled once, not per call. */
    @Test public void theVersePatternsAreCompiledOnce() throws Exception {
        int patterns = 0;
        for (java.lang.reflect.Field f : Lookup.class.getDeclaredFields()) {
            if (f.getType() != java.util.regex.Pattern.class) continue;
            int m = f.getModifiers();
            if (!f.getName().startsWith("VERSE_")) continue;
            assertTrue(f.getName() + " is static final",
                    java.lang.reflect.Modifier.isStatic(m) && java.lang.reflect.Modifier.isFinal(m));
            patterns++;
        }
        assertEquals(4, patterns);
    }
}
