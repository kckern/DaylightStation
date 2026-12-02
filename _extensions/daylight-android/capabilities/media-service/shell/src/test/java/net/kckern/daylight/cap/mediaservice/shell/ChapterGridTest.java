package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class ChapterGridTest {
    @Test public void aCellIsFinishedFromNinetyPercentStartedAboveNothingElsePlain() {
        assertEquals(ChapterGrid.State.FINISHED, ChapterGrid.cellState(0.9));
        assertEquals(ChapterGrid.State.FINISHED, ChapterGrid.cellState(1.0));
        assertEquals(ChapterGrid.State.STARTED, ChapterGrid.cellState(0.89));
        assertEquals(ChapterGrid.State.STARTED, ChapterGrid.cellState(0.01));
        assertEquals(ChapterGrid.State.NONE, ChapterGrid.cellState(0));
        assertEquals(ChapterGrid.State.NONE, ChapterGrid.cellState(-1));
        assertEquals(ChapterGrid.State.NONE, ChapterGrid.cellState(Double.NaN));
    }

    @Test public void onlyAScriptureBookOfTheTextLibraryIsAGrid() {
        assertTrue(ChapterGrid.isTextBook("c:text:scripture/bom/alma", "book"));
        assertFalse("an audiobook is parts", ChapterGrid.isTextBook("c:plex:55", "book"));
        assertFalse(ChapterGrid.isTextBook("c:text:scripture/bom", "collection"));
        assertFalse(ChapterGrid.isTextBook("c:text:talk/ldsgc/ldsgc202510", "series"));
    }

    private static JSONObject chapter(int n, long sec, double progress) throws Exception {
        JSONObject o = new JSONObject().put("id", "p:readalong:scripture/bom/sebom/" + n + "|text:scripture/bom/alma").put("chapter", n);
        if (sec > 0) o.put("durationSec", sec);
        if (progress > 0) o.put("progress", progress);
        return o;
    }

    @Test public void theHeaderCountsTheChaptersAndTheirTime() throws Exception {
        List<JSONObject> rows = Arrays.asList(chapter(1, 5400, 0), chapter(2, 6000, 0));
        assertEquals("2 chapters · 3 h 10 min", ChapterGrid.headerLine(rows));
        assertEquals("1 chapter", ChapterGrid.headerLine(Collections.singletonList(chapter(1, 0, 0))));
        assertEquals("", ChapterGrid.headerLine(Collections.emptyList()));
    }

    @Test public void aBookIsStartedOnceAnyChapterIs() throws Exception {
        assertFalse(ChapterGrid.started(Arrays.asList(chapter(1, 60, 0), chapter(2, 60, 0))));
        assertTrue(ChapterGrid.started(Arrays.asList(chapter(1, 60, 0), chapter(2, 60, 0.3))));
    }

    @Test public void aCellIsNumberedByItsChapterElseItsPlace() throws Exception {
        assertEquals(32, ChapterGrid.number(chapter(32, 0, 0), 0));
        assertEquals(4, ChapterGrid.number(new JSONObject().put("id", "p:x"), 3));
        assertEquals("Chapter 32, finished", ChapterGrid.spoken(32, ChapterGrid.State.FINISHED));
        assertEquals("Chapter 3", ChapterGrid.spoken(3, ChapterGrid.State.NONE));
    }

    @Test public void theHeaderAndResumeFollowTheWholeBookNotTheLoadedPage() throws Exception {
        List<JSONObject> firstPage = Arrays.asList(chapter(1, 60, 0), chapter(2, 60, 0));
        JSONObject level = new JSONObject().put("total", 150).put("totalDurationSec", 34_800).put("started", true)
                .put("resumeId", "p:readalong:scripture/ot/kjvf/120|text:scripture/ot/psalms");
        assertEquals("150\u00A0chapters · 9 h 40 min", ChapterGrid.headerLine(level, firstPage));
        assertTrue("a chapter begun on page 3 makes it Resume", ChapterGrid.started(level, firstPage));
        assertEquals("p:readalong:scripture/ot/kjvf/120|text:scripture/ot/psalms", ChapterGrid.resumeTarget(level, "c:text:scripture/ot/psalms"));
    }

    @Test public void withNoSummaryTheLoadedRowsSpeakAndResumePlaysTheBook() throws Exception {
        List<JSONObject> rows = Arrays.asList(chapter(1, 60, 0.5), chapter(2, 60, 0));
        assertEquals("2\u00A0chapters · 2 min", ChapterGrid.headerLine(null, rows));
        assertTrue(ChapterGrid.started(null, rows));
        assertFalse(ChapterGrid.started(new JSONObject().put("started", false).put("total", 150), rows));
        assertEquals("c:text:scripture/ot/psalms", ChapterGrid.resumeTarget(null, "c:text:scripture/ot/psalms"));
        assertEquals("c:text:scripture/ot/psalms", ChapterGrid.resumeTarget(new JSONObject().put("started", false), "c:text:scripture/ot/psalms"));
    }
}
