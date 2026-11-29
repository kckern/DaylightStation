package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class ContinueWatchingTest {
    private static JSONObject movie(String id, String title, long playhead, long duration, String lastPlayed) throws Exception {
        return new JSONObject().put("contentId", id).put("type", "movie").put("title", title).put("playhead", playhead)
                .put("duration", duration).put("percent", duration > 0 ? Math.round(playhead * 100.0 / duration) : 0)
                .put("lastPlayed", lastPlayed).put("finished", false).put("completedAt", JSONObject.NULL).put("reason", "unfinished")
                .put("thumbnail", "/api/v1/proxy/plex/library/metadata/1/thumb/1");
    }

    private static JSONObject episode(String id, String show, String title, int season, int number, long playhead, long duration, String lastPlayed) throws Exception {
        return movie(id, title, playhead, duration, lastPlayed).put("type", "episode").put("grandparentTitle", show)
                .put("parentIndex", season).put("itemIndex", number).put("parentId", "900");
    }

    private static JSONArray rows(JSONObject... items) throws Exception {
        JSONArray a = new JSONArray();
        for (JSONObject i : items) a.put(i);
        return ContinueWatching.rows(new JSONObject().put("items", a), null, 10);
    }

    @Test public void onlyFilmsAndEpisodesAreVideoRows() throws Exception {
        JSONObject book = new JSONObject().put("contentId", "plex:1").put("title", "A Book").put("kind", "books")
                .put("playContentId", "plex:2").put("partIndex", 2).put("playhead", 600).put("duration", 3600).put("type", "movie");
        JSONObject song = movie("plex:3", "A Song", 30, 200, "2026-11-01 10:00:00").put("type", "track");
        JSONObject noType = new JSONObject().put("contentId", "plex:4").put("title", "Untyped").put("playhead", 5).put("duration", 50);
        JSONArray out = rows(book, song, noType, movie("plex:5", "Sample Film", 600, 6000, "2026-11-01 10:00:00"),
                episode("plex:6", "Sample Show", "Pilot", 1, 1, 300, 1500, "2026-11-02 10:00:00"));
        assertEquals(2, out.length());
        assertEquals("plex:6", out.getJSONObject(0).getString("contentId"));
        assertEquals("plex:5", out.getJSONObject(1).getString("contentId"));
    }

    @Test public void aFinishedRowIsDropped() throws Exception {
        JSONArray out = rows(movie("plex:1", "Done", 6000, 6000, "2026-11-01 10:00:00").put("finished", true),
                movie("plex:2", "Done too", 5900, 6000, "2026-11-01 11:00:00").put("completedAt", "2026-11-01 11:00:00"),
                movie("plex:3", "Going", 100, 6000, "2026-11-01 12:00:00"));
        assertEquals(1, out.length());
        assertEquals("plex:3", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void rowsComeNewestFirstWhateverTheServerOrder() throws Exception {
        JSONArray out = rows(movie("plex:1", "Old", 10, 100, "2026-11-01 10:00:00"), movie("plex:2", "New", 10, 100, "2026-11-20 10:00:00"),
                movie("plex:3", "Mid", 10, 100, "2026-11-10 10:00:00"));
        assertEquals("plex:2", out.getJSONObject(0).getString("contentId"));
        assertEquals("plex:3", out.getJSONObject(1).getString("contentId"));
        assertEquals("plex:1", out.getJSONObject(2).getString("contentId"));
    }

    @Test public void theLatestSpotOrdersARowWhenThereAreSpots() throws Exception {
        JSONObject a = movie("plex:1", "A", 10, 100, "2026-11-01 10:00:00")
                .put("spots", new JSONArray().put(new JSONObject().put("lastPlayed", "2026-11-25 10:00:00").put("playhead", 10)));
        JSONArray out = rows(movie("plex:2", "B", 10, 100, "2026-11-10 10:00:00"), a);
        assertEquals("plex:1", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void theProgressAndTimeLeftComeFromPlayheadAndDuration() throws Exception {
        JSONObject r = rows(movie("plex:1", "Sample Film", 1500, 6000, "2026-11-01 10:00:00")).getJSONObject(0);
        assertEquals(0.25, r.getDouble("progress"), 0.001);
        assertEquals(4500, r.getLong("leftSec"));
        assertEquals("1 h 15 min left", r.getString("left"));
        assertEquals("1 h 15 min left", r.getString("subtitle"));
        assertEquals("movie", r.getString("kind"));
        assertTrue(r.getBoolean("video"));
        assertEquals("p:plex:1", r.getString("id"));
        assertEquals("Sample Film", r.getString("title"));
    }

    @Test public void thePercentIsUsedWhenThereIsNoDuration() throws Exception {
        JSONObject item = movie("plex:1", "Sample Film", 0, 0, "2026-11-01 10:00:00").put("percent", 40);
        JSONObject r = rows(item).getJSONObject(0);
        assertEquals(0.4, r.getDouble("progress"), 0.001);
        assertEquals("no length, no time said", "", r.getString("left"));
    }

    @Test public void theProgressIsClampedAndASliverOrAFullRowStillDraws() throws Exception {
        assertEquals(1.0, rows(movie("plex:1", "Over", 7000, 6000, "2026-11-01 10:00:00")).getJSONObject(0).getDouble("progress"), 0.001);
        assertEquals(0.0, rows(movie("plex:1", "None", 0, 6000, "2026-11-01 10:00:00").put("percent", 0)).getJSONObject(0).getDouble("progress"), 0.001);
    }

    @Test public void anEpisodeIsTitledByItsShowAndSaysItsPlace() throws Exception {
        JSONObject r = rows(episode("plex:7", "Sample Show", "The Pilot", 1, 3, 600, 2520, "2026-11-01 10:00:00")).getJSONObject(0);
        assertEquals("Sample Show", r.getString("title"));
        assertEquals("S1 E3", r.getString("label"));
        assertEquals("S1 E3 · 32 min left", r.getString("subtitle"));
        assertEquals("episode", r.getString("kind"));
        assertEquals("The Pilot", r.getString("episodeTitle"));
        assertEquals("the backend sends the season bare (parentRatingKey): the phone qualifies it with the episode's source", "p:plex:7|plex:900", r.getString("id"));
        assertEquals("Sample Show, S1 E3, The Pilot, 32 minutes left", r.getString("spoken"));
    }

    @Test public void anEpisodeWithNoShowNameIsTitledByItself() throws Exception {
        JSONObject item = episode("plex:7", "", "The Pilot", 0, 0, 600, 2520, "2026-11-01 10:00:00").put("grandparentTitle", JSONObject.NULL);
        JSONObject r = rows(item).getJSONObject(0);
        assertEquals("The Pilot", r.getString("title"));
        assertEquals("32 min left", r.getString("subtitle"));
        assertFalse(r.has("label"));
    }

    @Test public void aMovieIsALeafOnItsOwn() throws Exception {
        assertEquals("p:plex:1", rows(movie("plex:1", "Sample Film", 10, 100, "2026-11-01 10:00:00")).getJSONObject(0).getString("id"));
    }

    @Test public void aNextEpisodeOfferSaysUpNextWithNoProgress() throws Exception {
        JSONObject offer = episode("plex:8", "Sample Show", "Second", 1, 4, 0, 0, null).put("reason", "next-episode")
                .put("lastPlayed", JSONObject.NULL).put("percent", 0).put("after", "plex:7").put("afterPlayedAt", "2026-11-05 10:00:00");
        JSONObject r = rows(offer).getJSONObject(0);
        assertTrue(r.getBoolean("upNext"));
        assertEquals("S1 E4 · Up next", r.getString("subtitle"));
        assertEquals(0.0, r.getDouble("progress"), 0.001);
        assertEquals("Sample Show, S1 E4, Second, up next", r.getString("spoken"));
    }

    @Test public void anOfferIsOrderedByWhenTheEpisodeBeforeItWasFinished() throws Exception {
        JSONObject offer = episode("plex:8", "Sample Show", "Second", 1, 4, 0, 0, null).put("reason", "next-episode")
                .put("lastPlayed", JSONObject.NULL).put("afterPlayedAt", "2026-11-25 10:00:00");
        JSONArray out = rows(movie("plex:1", "Older", 10, 100, "2026-11-10 10:00:00"), offer);
        assertEquals("plex:8", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void aRowWithNoUsableIdOrTitleIsLeftOut() throws Exception {
        JSONArray out = rows(movie("", "No id", 10, 100, "2026-11-01 10:00:00"), movie("plex:2", "", 10, 100, "2026-11-01 10:00:00"),
                movie("not an id!", "Bad id", 10, 100, "2026-11-01 10:00:00"), movie("plex:3", "Fine", 10, 100, "2026-11-01 10:00:00"));
        assertEquals(1, out.length());
    }

    @Test public void theSameItemTwiceIsOneRow() throws Exception {
        assertEquals(1, rows(movie("plex:1", "A", 10, 100, "2026-11-01 10:00:00"), movie("plex:1", "A", 20, 100, "2026-11-02 10:00:00")).length());
    }

    @Test public void missingFieldsNeverThrow() throws Exception {
        JSONObject bare = new JSONObject().put("contentId", "plex:1").put("type", "movie").put("title", "Bare");
        JSONObject r = rows(bare).getJSONObject(0);
        assertEquals("", r.getString("left"));
        assertEquals("", r.getString("subtitle"));
        assertEquals(0, rows().length());
        assertEquals(0, ContinueWatching.rows(null, null, 5).length());
        assertEquals(0, ContinueWatching.rows(new JSONObject(), null, 5).length());
    }

    @Test public void theLimitCutsAfterTheOrder() throws Exception {
        JSONArray a = new JSONArray();
        for (int i = 1; i <= 5; i++) a.put(movie("plex:" + i, "M" + i, 10, 100, "2026-11-0" + i + " 10:00:00"));
        JSONArray out = ContinueWatching.rows(new JSONObject().put("items", a), null, 2);
        assertEquals(2, out.length());
        assertEquals("plex:5", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void noBackendMeansNoCoverUrlNotACrash() throws Exception {
        assertFalse(rows(movie("plex:1", "A", 10, 100, "2026-11-01 10:00:00")).getJSONObject(0).has("art"));
    }

    @Test public void aNumericOrAlreadyQualifiedOrBadParentIdIsHandled() throws Exception {
        assertEquals("a JSON number", "p:plex:7|plex:900",
                rows(episode("plex:7", "S", "E", 1, 1, 10, 100, "2026-11-01 10:00:00").put("parentId", 900)).getJSONObject(0).getString("id"));
        assertEquals("already qualified", "p:plex:7|plex:900",
                rows(episode("plex:7", "S", "E", 1, 1, 10, 100, "2026-11-01 10:00:00").put("parentId", "plex:900")).getJSONObject(0).getString("id"));
        assertEquals("a parent that cannot be an id leaves the episode alone", "p:plex:7",
                rows(episode("plex:7", "S", "E", 1, 1, 10, 100, "2026-11-01 10:00:00").put("parentId", "a|b")).getJSONObject(0).getString("id"));
        assertEquals("none", "p:plex:7",
                rows(episode("plex:7", "S", "E", 1, 1, 10, 100, "2026-11-01 10:00:00").put("parentId", JSONObject.NULL)).getJSONObject(0).getString("id"));
    }

    /** A carry-on row as the backend sends it: bare numeric parentId, the library, reason unfinished with spots. */
    @Test public void aRealShapeRowWorksEndToEnd() throws Exception {
        JSONObject real = new JSONObject("{\"contentId\":\"plex:7\",\"reason\":\"unfinished\",\"namespaceId\":null,\"lastPlayed\":\"2026-11-20 10:00:00\","
                + "\"playhead\":600,\"duration\":2520,\"percent\":24,\"finished\":false,\"completedAt\":null,\"playedOn\":null,"
                + "\"spots\":[{\"deviceId\":\"fleet:tv\",\"playhead\":600,\"lastPlayed\":\"2026-11-20 10:00:00\"}],"
                + "\"title\":\"The Pilot\",\"thumbnail\":\"/api/v1/proxy/plex/library/metadata/7/thumb/1\",\"type\":\"episode\","
                + "\"parentTitle\":\"Season 1\",\"grandparentTitle\":\"Sample Show\",\"parentId\":900,\"grandparentId\":800,"
                + "\"itemIndex\":3,\"parentIndex\":1,\"librarySectionID\":4,\"librarySectionTitle\":\"Series\"}");
        JSONObject r = rows(real).getJSONObject(0);
        assertEquals("p:plex:7|plex:900", r.getString("id"));
        assertEquals("S1 E3 · 32 min left", r.getString("subtitle"));
    }

    private static JSONObject in(JSONObject item, String id, String title) throws Exception {
        return item.put("librarySectionID", id).put("librarySectionTitle", title);
    }

    private static VideoSections libs() throws Exception {
        return VideoSections.of(new JSONObject("{\"items\":["
                + "{\"id\":\"plex:library/sections/3/all\",\"title\":\"Films\",\"type\":\"movie\"},"
                + "{\"id\":\"plex:library/sections/4/all\",\"title\":\"Series\",\"type\":\"show\"},"
                + "{\"id\":\"plex:library/sections/5/all\",\"title\":\"Music\",\"type\":\"artist\"}]}"));
    }

    private static JSONArray gated(VideoSections v, LibraryKinds k, JSONObject... items) throws Exception {
        JSONArray a = new JSONArray();
        for (JSONObject i : items) a.put(i);
        return ContinueWatching.rows(new JSONObject().put("items", a), null, 10, v, k);
    }

    @Test public void onlyRowsInAListedVideoLibraryAreKept() throws Exception {
        JSONArray out = gated(libs(), null,
                in(movie("plex:1", "A film", 10, 100, "2026-11-01 10:00:00"), "3", "Films"),
                in(episode("plex:2", "S", "E", 1, 1, 10, 100, "2026-11-02 10:00:00"), "4", "Series"),
                in(episode("plex:3", "A podcast", "Ep", 0, 0, 10, 100, "2026-11-03 10:00:00"), "5", "Music"),
                in(movie("plex:4", "A concert", 10, 100, "2026-11-04 10:00:00"), "5", "Music"),
                in(movie("plex:5", "By title only", 10, 100, "2026-11-05 10:00:00").put("librarySectionID", JSONObject.NULL), "", "Films"));
        assertEquals(3, out.length());
        assertEquals("plex:5", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void aRowThatNamesNoLibraryIsKeptWhenWeCannotTell() throws Exception {
        assertEquals(1, gated(libs(), null, movie("plex:1", "A film", 10, 100, "2026-11-01 10:00:00")).length());
    }

    @Test public void withNoLibrariesAnAudioKindLibraryIsExcludedAndTheRestKept() throws Exception {
        LibraryKinds kinds = LibraryKinds.of(new JSONObject().put("items", new JSONArray()
                .put(new JSONObject().put("id", "plex:library/sections/9/all").put("title", "Talks").put("sectionId", "9").put("kind", "talks"))
                .put(new JSONObject().put("id", "plex:library/sections/5/all").put("title", "Music").put("sectionId", "5").put("kind", "music"))));
        JSONArray out = gated(null, kinds,
                in(episode("plex:1", "A talk", "T", 0, 0, 10, 100, "2026-11-01 10:00:00"), "9", "Talks"),
                in(movie("plex:2", "A concert", 10, 100, "2026-11-02 10:00:00"), "5", "Music"),
                in(movie("plex:3", "A film", 10, 100, "2026-11-03 10:00:00"), "3", "Films"));
        assertEquals(1, out.length());
        assertEquals("plex:3", out.getJSONObject(0).getString("contentId"));
    }

    @Test public void recencyIsATimeNotAString() throws Exception {
        // 10:00 in one format vs 09:00 at -08:00 (= 17:00Z, later) and a Z time with fractions
        JSONArray out = rows(movie("plex:1", "Space", 10, 100, "2026-11-20 10:00:00"),
                movie("plex:2", "Offset", 10, 100, "2026-11-20T09:00:00-08:00"),
                movie("plex:3", "Zulu", 10, 100, "2026-11-20T12:00:00.500Z"),
                movie("plex:4", "Junk", 10, 100, "yesterday"));
        assertEquals("plex:2", out.getJSONObject(0).getString("contentId"));
        assertEquals("plex:3", out.getJSONObject(1).getString("contentId"));
        assertEquals("plex:1", out.getJSONObject(2).getString("contentId"));
        assertEquals("plex:4", out.getJSONObject(3).getString("contentId"));
    }
}
