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
}
