package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class VideoAboutTest {
    /** What GET /api/v1/info/plex/<id> really returns: identity, duration, thumbnail, metadata; no watch state at all. */
    private static JSONObject info(String type) throws Exception {
        return new JSONObject("{\"contentId\":\"plex:101\",\"id\":\"plex:101\",\"source\":\"plex\",\"type\":\"" + type + "\",\"title\":\"Sample\","
                + "\"duration\":6120,\"thumbnail\":\"/api/v1/proxy/plex/library/metadata/101/thumb/1\","
                + "\"metadata\":{\"type\":\"" + type + "\",\"summary\":\"A plot.\",\"year\":2011}}");
    }

    @Test public void anInfoAnswerWithNoWatchStateSaysNothingAboutIt() throws Exception {
        JSONObject about = VideoAbout.of(info("movie"), null);
        assertFalse("not known is not false: the row the page came from decides", about.has("watched"));
        assertFalse(about.has("resumeSec"));
        assertEquals("A plot.", about.getString("summary"));
    }

    @Test public void watchStateThatIsThereIsReported() throws Exception {
        JSONObject i = info("movie").put("watchProgress", 95);
        assertTrue(VideoAbout.of(i, null).getBoolean("watched"));
        JSONObject part = info("movie");
        part.getJSONObject("metadata").put("watchSeconds", 900);
        JSONObject about = VideoAbout.of(part, null);
        assertFalse(about.getBoolean("watched"));
        assertEquals(900, about.getLong("resumeSec"));
    }

    @Test public void aShowsSeasonCountIsTheMetadatasNeverItsChildCount() throws Exception {
        JSONObject show = info("show");
        show.getJSONObject("metadata").put("childCount", 62).put("seasonCount", 3);
        JSONObject about = VideoAbout.of(show, null);
        assertEquals(3, about.getInt("seasons"));
        assertFalse("62 is the episodes", about.has("children"));
        JSONObject noSeasons = info("show");
        noSeasons.getJSONObject("metadata").put("childCount", 62);
        assertFalse(VideoAbout.of(noSeasons, null).has("seasons"));
    }

    @Test public void aSeasonsChildCountIsItsEpisodes() throws Exception {
        JSONObject season = info("season");
        season.getJSONObject("metadata").put("childCount", 12);
        assertEquals(12, VideoAbout.of(season, null).getInt("children"));
    }
}
