package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class VideoRowsTest {
    @Test public void runtimeIsHoursAndMinutesToTheNearestMinute() {
        assertEquals("42 min", VideoRows.runtime(2520));
        assertEquals("1 h 42 min", VideoRows.runtime(6120));
        assertEquals("2 h", VideoRows.runtime(7200));
        assertEquals("1 min", VideoRows.runtime(20));
        assertEquals("a length of nothing says nothing", "", VideoRows.runtime(0));
        assertEquals("", VideoRows.runtime(-5));
    }

    @Test public void anEpisodeLabelIsSeasonAndEpisode() {
        assertEquals("S1 E3", VideoRows.episodeLabel(1, 3));
        assertEquals("S12 E10", VideoRows.episodeLabel(12, 10));
        assertEquals("a season with no episode number", "S2", VideoRows.episodeLabel(2, 0));
        assertEquals("an episode with no season", "E4", VideoRows.episodeLabel(0, 4));
        assertEquals("", VideoRows.episodeLabel(0, 0));
    }

    @Test public void theKindIsThePlexTypeAndNothingElse() throws Exception {
        assertEquals("movie", VideoRows.kindOf(new JSONObject().put("type", "movie")));
        assertEquals("show", VideoRows.kindOf(new JSONObject().put("type", "show")));
        assertEquals("season", VideoRows.kindOf(new JSONObject().put("type", "season")));
        assertEquals("episode", VideoRows.kindOf(new JSONObject().put("type", "episode")));
        assertEquals("from the metadata when the item has none of its own", "movie",
                VideoRows.kindOf(new JSONObject().put("metadata", new JSONObject().put("type", "movie"))));
        assertNull(VideoRows.kindOf(new JSONObject().put("type", "album")));
        assertNull(VideoRows.kindOf(new JSONObject()));
    }

    @Test public void watchedIsTheFlagOrAPlayCount() throws Exception {
        assertTrue(VideoRows.watched(new JSONObject().put("isWatched", true)));
        assertTrue(VideoRows.watched(new JSONObject().put("playCount", 2)));
        assertFalse(VideoRows.watched(new JSONObject().put("playCount", 0)));
        assertFalse(VideoRows.watched(new JSONObject()));
        assertFalse("a flag said false wins over nothing", VideoRows.watched(new JSONObject().put("isWatched", false)));
    }

    @Test public void aMovieLineIsYearThenRuntime() throws Exception {
        assertEquals("2011 · 1 h 42 min", VideoRows.line("movie", new JSONObject().put("year", 2011).put("duration", 6120)));
        assertEquals("2011", VideoRows.line("movie", new JSONObject().put("year", "2011")));
        assertEquals("1 h 42 min", VideoRows.line("movie", new JSONObject().put("duration", 6120)));
        assertEquals("a year of 0 is no year", "", VideoRows.line("movie", new JSONObject().put("year", 0)));
        assertEquals("", VideoRows.line("movie", new JSONObject()));
    }

    @Test public void aShowLineIsYearThenItsSeasons() throws Exception {
        assertEquals("2008 · 3 seasons", VideoRows.line("show", new JSONObject().put("year", 2008).put("childCount", 3)));
        assertEquals("1 season", VideoRows.line("show", new JSONObject().put("childCount", 1)));
        assertEquals("", VideoRows.line("show", new JSONObject()));
    }

    @Test public void aSeasonLineCountsItsEpisodes() throws Exception {
        assertEquals("12 episodes", VideoRows.line("season", new JSONObject().put("childCount", 12)));
        assertEquals("1 episode", VideoRows.line("season", new JSONObject().put("leafCount", 1)));
        assertEquals("", VideoRows.line("season", new JSONObject()));
    }

    @Test public void anEpisodeLineIsItsLabelRuntimeAndWatchedMark() throws Exception {
        JSONObject e = new JSONObject().put("parentIndex", 1).put("itemIndex", 3).put("duration", 2520);
        assertEquals("S1 E3 · 42 min", VideoRows.line("episode", e));
        assertEquals("S1 E3 · 42 min · Watched", VideoRows.line("episode", e.put("playCount", 1)));
        assertEquals("a missing season and length", "E3", VideoRows.line("episode", new JSONObject().put("itemIndex", 3)));
        assertEquals("", VideoRows.line("episode", new JSONObject()));
    }

    @Test public void aWatchedMovieSaysSo() throws Exception {
        assertEquals("2011 · Watched", VideoRows.line("movie", new JSONObject().put("year", 2011).put("playCount", 1)));
    }

    @Test public void aSeasonsNumberComesFromItsIndexOrItsTitle() throws Exception {
        assertEquals(2, VideoRows.seasonNumber(new JSONObject().put("itemIndex", 2).put("title", "Whatever")));
        assertEquals(3, VideoRows.seasonNumber(new JSONObject().put("title", "Season 3")));
        assertEquals(0, VideoRows.seasonNumber(new JSONObject().put("title", "Specials")));
    }

    @Test public void theSpokenRowSaysTitleLabelAndLength() throws Exception {
        JSONObject e = new JSONObject().put("parentIndex", 1).put("itemIndex", 3).put("duration", 2520);
        assertEquals("S1 E3, Pilot, 42 min", VideoRows.spoken("episode", "Pilot", e));
        assertEquals("A Film, 2011", VideoRows.spoken("movie", "A Film", new JSONObject().put("year", 2011)));
    }
}
