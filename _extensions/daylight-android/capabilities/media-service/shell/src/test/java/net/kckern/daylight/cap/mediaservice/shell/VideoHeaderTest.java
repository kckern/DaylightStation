package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class VideoHeaderTest {
    private static final String DOT = " · ";

    @Test public void aMoviesByLineIsYearRuntimeAndContentRatingNeverABareNumber() throws Exception {
        JSONObject about = new JSONObject().put("year", "2011").put("runtime", "1 h 42 min").put("contentRating", "PG").put("rating", "7.4");
        assertEquals("2011" + DOT + "1 h 42 min" + DOT + "PG", VideoHeader.byLine("movie", "row words", about));
    }

    @Test public void anEpisodesByLineNamesItsShowAndPlace() throws Exception {
        JSONObject about = new JSONObject().put("show", "Sample Show").put("season", 1).put("episode", 3).put("runtime", "42 min").put("year", "2009");
        assertEquals("Sample Show" + DOT + "S1 E3" + DOT + "2009" + DOT + "42 min", VideoHeader.byLine("episode", "", about));
    }

    @Test public void aShowsByLineCountsItsSeasonsFromTheSeasonCountOrTheLoadedRows() throws Exception {
        JSONObject about = new JSONObject().put("year", "2008").put("seasons", 3);
        assertEquals("2008" + DOT + "3 seasons", VideoHeader.byLine("show", "", about));
        assertEquals("1 season", VideoHeader.byLine("show", "", new JSONObject().put("seasons", 1)));
        assertEquals("the loaded season rows when home gave no count", "2008" + DOT + "2 seasons",
                VideoHeader.byLine("show", "", new JSONObject().put("year", "2008"), 2));
    }

    /** childCount on a show is its episodes: never printed as seasons. */
    @Test public void aShowsChildrenAreNeverSaidAsSeasons() throws Exception {
        assertEquals("2008", VideoHeader.byLine("show", "", new JSONObject().put("year", "2008").put("children", 62)));
    }

    @Test public void watchedAndAPlaceComeFromTheRowUntilTheAboutHasThem() throws Exception {
        assertTrue(VideoHeader.watched(null, true));
        assertTrue("an about that says nothing leaves the row's word", VideoHeader.watched(new JSONObject().put("year", "2011"), true));
        assertFalse("an about that says so wins", VideoHeader.watched(new JSONObject().put("watched", false), true));
        assertEquals(900, VideoHeader.resumeSec(null, 900, false));
        assertEquals(1200, VideoHeader.resumeSec(new JSONObject().put("resumeSec", 1200), 900, false));
        assertEquals("a watched item has no place", 0, VideoHeader.resumeSec(null, 900, true));
        assertTrue(VideoHeader.started(null, false, 900));
        assertFalse(VideoHeader.started(null, true, 900));
        assertFalse(VideoHeader.started(null, false, 0));
    }

    /** The count line under the header already says "12 episodes · 5 h": the by-line must not say it again. */
    @Test public void aSeasonsByLineDoesNotRepeatTheCountLine() throws Exception {
        assertEquals("", VideoHeader.byLine("season", "12 episodes", new JSONObject().put("children", 12)));
        assertEquals("", VideoHeader.byLine("season", "", new JSONObject().put("children", 12)));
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
