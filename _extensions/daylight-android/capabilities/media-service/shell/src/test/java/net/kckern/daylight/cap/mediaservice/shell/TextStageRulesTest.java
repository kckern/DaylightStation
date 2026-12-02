package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class TextStageRulesTest {
    @Test public void whichStageOpens() {
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.opening("scripture", null, false));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.opening("hymn", "cover", false));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.opening("", null, false));          // not a text item
        assertEquals(TextStage.Open.KEEP, TextStage.Rules.opening("scripture", null, true));    // next item of a queue: the stage that is up stays
    }

    @Test public void aNonTextItemArrivingFromAQueueGoesToTheCover() {
        assertEquals(TextStage.Open.COVER, TextStage.Rules.opening("", null, true));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.opening(null, "text", true));
    }

    @Test public void aTalkOpensOnItsTextUntilItsPictureStagesExist() {
        // B11 adds the picture stages; until then a talk's both/read open the text stage.
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.opening("talk", null, false));
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.opening("talk", "read", false));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.opening("talk", "cover", false));
    }

    @Test public void whatAnAnswerDoesToTheStage() {
        assertEquals(TextStage.Show.TEXT, TextStage.Rules.onAnswer(true, false, false));
        assertEquals(TextStage.Show.COVER_WITH_SNACK, TextStage.Rules.onAnswer(false, true, false));  // none, arriving from the text stage
        assertEquals(TextStage.Show.COVER, TextStage.Rules.onAnswer(false, false, false));
        assertEquals(TextStage.Show.FAILED, TextStage.Rules.onAnswer(false, true, true));
    }

    @Test public void detailWord() {
        assertEquals("estimated", TextStage.Rules.detail(TextModel.Source.ESTIMATED, "network"));
        assertEquals("kept", TextStage.Rules.detail(TextModel.Source.ESTIMATED, "kept"));
        assertEquals("none", TextStage.Rules.detail(null, "network"));
        assertEquals("anchored", TextStage.Rules.detail(TextModel.Source.ANCHORED, "warm"));
        assertEquals("measured", TextStage.Rules.detail(TextModel.Source.MEASURED, "network"));
        assertEquals("failed", TextStage.Rules.detail(null, "failed"));
    }

    @Test public void theWordSavedWhenThePersonSwitches() {
        assertEquals("text", TextStage.Rules.savedWord("scripture", true));
        assertEquals("cover", TextStage.Rules.savedWord("hymn", false));
        assertEquals("read", TextStage.Rules.savedWord("talk", true));   // a talk's text-only stage is "read"
        assertEquals(TextPrefs.Stage.READ, TextPrefs.stageOf(TextStage.Rules.savedWord("talk", true), "talk"));
        assertEquals(TextPrefs.Stage.TEXT, TextPrefs.stageOf(TextStage.Rules.savedWord("poem", true), "poem"));
    }

    @Test public void aTextAnswerIsParsedWithWhereItCameFrom() throws Exception {
        String reply = new JSONObject().put("ok", true).put("from", "warm").put("etag", "\"e1\"")
                .put("text", new JSONObject(TextModelTest.ALMA)).toString();
        TextStage.Answer a = TextStage.Rules.read(reply);
        assertEquals(TextStage.Answer.Kind.TEXT, a.kind);
        assertNotNull(a.model);
        assertEquals(3, a.model.blocks.size());
        assertEquals("warm", a.from);
        assertEquals("\"e1\"", a.etag);
        assertFalse(a.routeMissing);
        assertFalse(a.anchorRefused);
    }

    @Test public void noneAndAnOlderHome() throws Exception {
        TextStage.Answer none = TextStage.Rules.read(new JSONObject().put("ok", true).put("none", true).put("from", "network").toString());
        assertEquals(TextStage.Answer.Kind.NONE, none.kind);
        assertNull(none.model);
        assertFalse(none.routeMissing);
        TextStage.Answer old = TextStage.Rules.read(new JSONObject().put("ok", true).put("none", true).put("routeMissing", true).toString());
        assertEquals(TextStage.Answer.Kind.NONE, old.kind);
        assertTrue(old.routeMissing);
        // a text with no blocks is no text to show
        TextStage.Answer empty = TextStage.Rules.read(new JSONObject().put("ok", true).put("text", new JSONObject().put("kind", "poem")).toString());
        assertEquals(TextStage.Answer.Kind.NONE, empty.kind);
    }

    @Test public void aRefusedAnchorIsCarriedOnTheAnswer() throws Exception {
        TextStage.Answer a = TextStage.Rules.read(new JSONObject().put("ok", true).put("anchorRefused", true)
                .put("text", new JSONObject(TextModelTest.ALMA)).toString());
        assertTrue(a.anchorRefused);
    }

    @Test public void failuresSayWhy() throws Exception {
        assertEquals("timeout", TextStage.Rules.read(new JSONObject().put("ok", false).put("error", "unreachable").put("reason", "timeout").toString()).why);
        assertEquals("offline", TextStage.Rules.read(new JSONObject().put("ok", false).put("error", "unreachable").put("reason", "unreachable").toString()).why);
        assertEquals("http_502", TextStage.Rules.read(new JSONObject().put("ok", false).put("error", "backend_refused").put("reason", "home-error").toString()).why);
        assertEquals("http_400", TextStage.Rules.read(new JSONObject().put("ok", false).put("error", "bad_request").toString()).why);
        TextStage.Answer garbled = TextStage.Rules.read("not json");
        assertEquals(TextStage.Answer.Kind.FAILED, garbled.kind);
        assertEquals("offline", TextStage.Rules.read(null).why);
        assertEquals("timeout", TextStage.Answer.failed("timeout").why);
    }

    @Test public void onlyAnItemOpenOrChangeAsksForTheText() {
        assertTrue(TextStage.Rules.asks("readalong:scripture/bom/sebom/1", "", "scripture"));
        assertFalse(TextStage.Rules.asks("readalong:scripture/bom/sebom/1", "readalong:scripture/bom/sebom/1", "scripture"));
        assertFalse(TextStage.Rules.asks("plex:5", "", ""));
        assertFalse(TextStage.Rules.asks("", "plex:4", "scripture"));
    }

    @Test public void aTappedStartOpensOnTheStageItsKindOpensOn() {
        // while the tap is starting: the text stage at once for a text item (header, Loading), never the cover first
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.onStart("scripture", null));
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.onStart("talk", "read"));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.onStart("hymn", "cover"));
        assertEquals(TextStage.Open.COVER, TextStage.Rules.onStart("", null));
    }

    @Test public void onlyTheTextButtonBadgeAndCornerSaveTheStage() {
        assertTrue(TextStage.Rules.savesChoice("button"));
        assertTrue(TextStage.Rules.savesChoice("badge"));
        assertTrue(TextStage.Rules.savesChoice("cover"));
        assertFalse(TextStage.Rules.savesChoice("back"));
    }

    @Test public void theTextStageInOneColumnHidesTheDeckAndInTwoPanesKeepsIt() {
        QueueChrome one = QueueChrome.of(false, true, false);
        assertFalse(one.deck);
        assertFalse(one.strip);
        QueueChrome two = QueueChrome.of(false, true, true);
        assertTrue(two.deck);
        assertFalse(two.strip);
        QueueChrome queue = QueueChrome.of(true, false, false);
        assertFalse(queue.deck);
        assertTrue(queue.strip);
        assertTrue(QueueChrome.of(false, false, false).deck);
    }

    // ---- B10: resume, recreate ----

    @Test public void aStartPartWayInIsAResumeExceptForAHymn() {
        assertTrue(TextStage.Rules.resumes("scripture", 61_000));
        assertTrue(TextStage.Rules.resumes("talk", 600_000));
        assertTrue(TextStage.Rules.resumes("poem", 12_000));
        assertFalse("hymns start at the beginning", TextStage.Rules.resumes("hymn", 61_000));
        assertFalse("not a text item", TextStage.Rules.resumes("", 61_000));
        assertFalse("from the start", TextStage.Rules.resumes("scripture", 0));
        assertFalse("unknown", TextStage.Rules.resumes("scripture", -1));
        assertFalse("a landing frame a moment late is still the beginning",
                TextStage.Rules.resumes("scripture", TextStage.Rules.RESUME_FLOOR_MS - 1));
        assertTrue(TextStage.Rules.resumes("scripture", TextStage.Rules.RESUME_FLOOR_MS));
    }

    @Test public void resumeBlockIsTheBlockMarkedAtThatPosition() {
        long[] starts = { -1, 0, 20_000, 40_000 };   // a heading, then three timed blocks
        assertEquals(1, TextStage.Rules.resumeBlock(starts, 60_000, 5_000));
        assertEquals(2, TextStage.Rules.resumeBlock(starts, 60_000, 25_000));
        assertEquals(3, TextStage.Rules.resumeBlock(starts, 60_000, 59_000));
        // the mark leads the sound a little, as the view's does
        assertEquals(2, TextStage.Rules.resumeBlock(starts, 60_000, 20_000 - TextTiming.LEAD_MS));
    }

    @Test public void resumeBlockWithNothingToMark() {
        assertEquals(-1, TextStage.Rules.resumeBlock(null, 60_000, 5_000));
        assertEquals(-1, TextStage.Rules.resumeBlock(new long[] { -1, 10_000 }, 60_000, 2_000));   // the lead-in
        assertEquals(-1, TextStage.Rules.resumeBlock(new long[] { 0, 10_000 }, 0, 2_000));         // no duration yet
    }

    @Test public void resumeLineNamesTheBlockInTheTimingsWords() throws Exception {
        TextModel m = TextModel.parse(new JSONObject(TextModelTest.ALMA));
        int verse = -1;
        for (int i = 0; i < m.blocks.size(); i++) if (m.blockName(i) != null && m.blockName(i).startsWith("verse")) { verse = i; break; }
        assertTrue(verse >= 0);
        String name = m.blockName(verse);
        assertEquals("Resumed near " + name, TextStage.Rules.resumeWords(m, verse, false));
        assertNull("an untimed block has no line", TextStage.Rules.resumeWords(m, -1, false));
        assertNull(TextStage.Rules.resumeWords(null, verse, false));
    }

    @Test public void awayHoursFromTheLastPlayedTime() {
        long h = 3_600_000L;
        assertEquals(-1, TextStage.Rules.awayHours(0, 100 * h));            // not known: left out
        assertEquals(-1, TextStage.Rules.awayHours(-5, 100 * h));
        assertEquals(30, TextStage.Rules.awayHours(70 * h, 100 * h));
        assertEquals(0, TextStage.Rules.awayHours(100 * h - 60_000, 100 * h));
        assertEquals(0, TextStage.Rules.awayHours(101 * h, 100 * h));       // a clock ahead: never negative
        assertEquals("rounded to the nearest hour", 1, TextStage.Rules.awayHours(100 * h - 40 * 60_000, 100 * h));
        assertEquals(31, TextStage.Rules.awayHours(100 * h - (30 * h + 36 * 60_000), 100 * h));
        assertEquals(30, TextStage.Rules.awayHours(100 * h - (30 * h + 20 * 60_000), 100 * h));
    }

    @Test public void aRecreateWithTheTextUpReopensTheText() {
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.reopening("scripture", "cover", true));
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.reopening("hymn", null, true));
        assertEquals("not a text item: the cover", TextStage.Open.COVER, TextStage.Rules.reopening("", null, true));
        // the text was not up: as any open
        assertEquals(TextStage.Open.COVER, TextStage.Rules.reopening("scripture", "cover", false));
        assertEquals(TextStage.Open.TEXT, TextStage.Rules.reopening("scripture", null, false));
    }

    @Test public void aStartFoundOnlyByPlayingIsNotAResume() {
        // landed because it had been playing a while: the position is time played, not where it started
        assertEquals(-1, TextStage.Rules.landedStartMs(5_000, true));
        assertEquals(61_000, TextStage.Rules.landedStartMs(61_000, false));
        assertEquals(0, TextStage.Rules.landedStartMs(0, false));
        assertFalse(TextStage.Rules.resumes("scripture", TextStage.Rules.landedStartMs(5_000, true)));
    }

    @Test public void aTalkOpensItsTextWithOrWithoutThePicture() {
        assertEquals(TalkStage.Mode.BOTH, TextStage.Rules.talkOpening(null, false, false));
        assertEquals(TalkStage.Mode.BOTH, TextStage.Rules.talkOpening("both", false, false));
        assertEquals(TalkStage.Mode.READ, TextStage.Rules.talkOpening("read", false, false));
        assertEquals(TalkStage.Mode.BOTH, TextStage.Rules.talkOpening("cover", false, false));
        assertEquals(TalkStage.Mode.READ, TextStage.Rules.talkOpening("both", true, false));
        assertEquals(TalkStage.Mode.READ, TextStage.Rules.talkOpening("both", false, true));
    }

    @Test public void aTalkRemembersItsPictureChoiceWithTheTextStage() {
        assertEquals("both", TextStage.Rules.savedWord("talk", true, TalkStage.Mode.BOTH));
        assertEquals("both", TextStage.Rules.savedWord("talk", true, TalkStage.Mode.WATCH));
        assertEquals("read", TextStage.Rules.savedWord("talk", true, TalkStage.Mode.READ));
        assertEquals("cover", TextStage.Rules.savedWord("talk", false, TalkStage.Mode.BOTH));
        assertEquals("text", TextStage.Rules.savedWord("scripture", true, TalkStage.Mode.BOTH));
    }

    /** text.seek's target: a tap seeks the screen when a screen is the target (spec 7.7, P16). */
    @Test public void seekTarget() {
        assertEquals("screen", TextStage.Rules.seekTargetWord(true));
        assertEquals("local", TextStage.Rules.seekTargetWord(false));
    }

    /**
     * The blocks' starts are due whenever there is text and a duration, whatever stage is up (a
     * search hit plays from its block with the cover showing), once per duration.
     */
    @Test public void marksAreDueWithTextAndADurationWhateverTheStage() {
        assertTrue(TextStage.Rules.marksDue(true, 600_000, false, -1));
        assertFalse("no duration yet", TextStage.Rules.marksDue(true, 0, false, -1));
        assertFalse("no text", TextStage.Rules.marksDue(false, 600_000, false, -1));
        assertFalse("built for this duration", TextStage.Rules.marksDue(true, 600_000, true, 600_000));
        assertTrue("the duration changed", TextStage.Rules.marksDue(true, 601_000, true, 600_000));
    }

    /** A verse of the chapter already up with its text: armed at the tap; otherwise when the text answers. */
    @Test public void aSearchBlockIsArmedAtOnceForTheItemUpWithItsText() {
        assertTrue(TextStage.Rules.searchBlockNow(true, true));
        assertFalse("another item is up", TextStage.Rules.searchBlockNow(false, true));
        assertFalse("its text is not up yet", TextStage.Rules.searchBlockNow(true, false));
    }

    @Test public void aSearchBlockPlaysOnceReadyAndIsDroppedWhenItsItemGoes() {
        String alma = "readalong:scripture/bom/sebom/34541", other = "readalong:scripture/bom/sebom/1";
        TextStage.Rules.SearchStep W = TextStage.Rules.SearchStep.WAIT, P = TextStage.Rules.SearchStep.PLAY, D = TextStage.Rules.SearchStep.DROP;
        assertEquals("the old item, before the tap's item came", W, TextStage.Rules.searchBlockStep(false, false, other, alma, true, true));
        assertEquals("a start landing (no item)", W, TextStage.Rules.searchBlockStep(true, true, "", alma, false, true));
        assertEquals("not armed yet", W, TextStage.Rules.searchBlockStep(false, true, alma, alma, true, false));
        assertEquals("no starts yet", W, TextStage.Rules.searchBlockStep(true, true, alma, alma, false, false));
        assertEquals("the tap's load still landing", W, TextStage.Rules.searchBlockStep(true, true, alma, alma, true, true));
        assertEquals(P, TextStage.Rules.searchBlockStep(true, true, alma, alma, true, false));
        assertEquals("its item went: no stale seek later", D, TextStage.Rules.searchBlockStep(true, true, other, alma, true, false));
    }

    /** Kept, offline, its text never fetched (readalong spec 6.2): the cover, no snackbar, and the status line says why. */
    @Test public void aKeptItemWhoseTextWasNotKeptYetIsTheCoverWithTheOfflineLine() {
        TextStage.Answer a = TextStage.Rules.read("{\"ok\":true,\"from\":\"kept\",\"none\":true,\"notKept\":true}");
        assertEquals(TextStage.Answer.Kind.NONE, a.kind);
        assertTrue(a.notKept);
        assertEquals(TextStage.Show.COVER, TextStage.Rules.onAnswer(false, true, false, true));
        assertEquals("Offline · the text was not kept yet", TextStage.Rules.statusLine(true));
        assertEquals("", TextStage.Rules.statusLine(false));
        assertFalse(TextStage.Rules.read("{\"ok\":true,\"none\":true}").notKept);
        assertEquals(TextStage.Show.COVER_WITH_SNACK, TextStage.Rules.onAnswer(false, true, false, false));
    }
    /** text.shown waits for the sound when the text came first, so msAfterSound is negative then (spec 14.1). */
    @Test public void textShownWaitsForTheSoundAndSaysWhichCameFirst() {
        assertFalse("not drawn yet", TextStage.Rules.shownDue(false, -1, 1_000, false, false));
        assertTrue("drawn after the sound started", TextStage.Rules.shownDue(false, 2_000, 1_000, false, false));
        assertFalse("drawn first: wait for the sound", TextStage.Rules.shownDue(false, 2_000, -1, false, false));
        assertTrue("the item goes with no sound: said then", TextStage.Rules.shownDue(false, 2_000, -1, true, false));
        assertFalse("said once", TextStage.Rules.shownDue(true, 2_000, 1_000, true, false));
        // Opened paused: said at draw (paused:true), never held for however long the person waits to press play.
        assertTrue(TextStage.Rules.shownDue(false, 2_000, -1, false, true));
        assertFalse(TextStage.Rules.shownDue(true, 2_000, -1, false, true));
        assertTrue("paused only counts with no sound yet", TextStage.Rules.shownPaused(true, -1));
        assertFalse(TextStage.Rules.shownPaused(true, 1_000));
        assertFalse(TextStage.Rules.shownPaused(false, -1));
        assertEquals(Long.valueOf(1_000), TextStage.Rules.msAfterSound(2_000, 1_000));
        assertEquals("the text first", Long.valueOf(-500), TextStage.Rules.msAfterSound(2_000, 2_500));
        assertNull("no sound came", TextStage.Rules.msAfterSound(2_000, -1));
    }
}
