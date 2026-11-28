package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class VideoHeaderTest {
    private static final String DOT = " · ";

    @Test public void aMoviesByLineIsYearRuntimeRatings() throws Exception {
        JSONObject about = new JSONObject().put("year", "2011").put("runtime", "1 h 42 min").put("contentRating", "PG").put("rating", "7.4");
        assertEquals("2011" + DOT + "1 h 42 min" + DOT + "PG" + DOT + "7.4", VideoHeader.byLine("movie", "row words", about));
    }

    @Test public void anEpisodesByLineNamesItsShowAndPlace() throws Exception {
        JSONObject about = new JSONObject().put("show", "Sample Show").put("season", 1).put("episode", 3).put("runtime", "42 min").put("year", "2009");
        assertEquals("Sample Show" + DOT + "S1 E3" + DOT + "2009" + DOT + "42 min", VideoHeader.byLine("episode", "", about));
    }

    @Test public void aShowsByLineCountsItsSeasons() throws Exception {
        JSONObject about = new JSONObject().put("year", "2008").put("children", 3);
        assertEquals("2008" + DOT + "3 seasons", VideoHeader.byLine("show", "", about));
        assertEquals("1 season", VideoHeader.byLine("show", "", new JSONObject().put("children", 1)));
    }

    @Test public void aSeasonsByLineIsItsRowWords() throws Exception {
        assertEquals("12 episodes", VideoHeader.byLine("season", "12 episodes", new JSONObject().put("children", 12)));
        assertEquals("12 episodes", VideoHeader.byLine("season", "", new JSONObject().put("children", 12)));
    }

    @Test public void beforeHomeAnswersTheRowsWordsStandIn() {
        assertEquals("2011 · 1 h 42 min", VideoHeader.byLine("movie", "2011 · 1 h 42 min", null));
        assertEquals("", VideoHeader.byLine("movie", "", null));
    }

    @Test public void aWatchedMarkInTheRowWordsIsDroppedFromThePageLine() {
        assertEquals("2011", VideoHeader.byLine("movie", "2011 · Watched", null));
    }

    @Test public void resumeNeedsAPlaceAndAnUnfinishedItem() throws Exception {
        assertTrue(VideoHeader.started(new JSONObject().put("resumeSec", 600).put("watched", false)));
        assertFalse(VideoHeader.started(new JSONObject().put("resumeSec", 600).put("watched", true)));
        assertFalse(VideoHeader.started(new JSONObject().put("watched", false)));
        assertFalse(VideoHeader.started(null));
    }

    @Test public void theMarkWordsFlipWithWhatIsKnown() {
        assertEquals("Mark watched", VideoHeader.markWords(false));
        assertEquals("Mark unwatched", VideoHeader.markWords(true));
    }

    @Test public void aRowsWordsGainAndLoseTheWatchedMark() {
        assertEquals("2011 \u00b7 Watched", VideoHeader.rowWords("2011", true));
        assertEquals("Watched", VideoHeader.rowWords("", true));
        assertEquals("2011", VideoHeader.rowWords("2011 \u00b7 Watched", false));
        assertEquals("2011 \u00b7 Watched", VideoHeader.rowWords("2011 \u00b7 Watched", true));
        assertEquals("", VideoHeader.rowWords("Watched", false));
    }
}
