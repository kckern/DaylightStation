package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

public class TextSeekTest {
    private static TextModel model(String timing) throws Exception {
        return TextModel.parse(new JSONObject("{\"id\":\"x:1\",\"kind\":\"scripture\",\"title\":\"Alma 32\",\"rev\":\"r\","
                + "\"context\":{\"book\":\"Alma\",\"chapter\":\"32\"},\"timing\":" + timing + ",\"blocks\":["
                + "{\"t\":\"heading\",\"text\":\"H\"},"
                + "{\"t\":\"verse\",\"n\":\"1\",\"chars\":88,\"lines\":[{\"text\":\"a\"}]},"
                + "{\"t\":\"verse\",\"n\":\"2\",\"chars\":88,\"lines\":[{\"text\":\"b\"}]}]}"));
    }

    @Test public void blockPctIsThePlaceInTheText() {
        assertEquals(50, TextStage.Rules.blockPct(2, 5));
        assertEquals(0, TextStage.Rules.blockPct(0, 1));
        assertEquals(100, TextStage.Rules.blockPct(4, 5));
        assertEquals(0, TextStage.Rules.blockPct(-1, 5));
        assertEquals(100, TextStage.Rules.blockPct(9, 5));
    }

    @Test public void deltaIsPositionMinusWhatTheTimingSaid() {
        assertEquals(1_200, TextStage.Rules.anchorDelta(new long[]{0, 10_000}, 1, 11_200));
        assertEquals(-500, TextStage.Rules.anchorDelta(new long[]{0, 10_000}, 1, 9_500));
        assertEquals(0, TextStage.Rules.anchorDelta(new long[]{-1, 10_000}, 0, 9_500));   // a heading has no start
        assertEquals(0, TextStage.Rules.anchorDelta(null, 0, 9_500));
    }

    @Test public void aTapSeeksToTheBlocksStartOnlyForATimedBlock() {
        long[] s = { -1, 2_000, 9_000 };
        assertEquals(2_000, TextStage.Rules.seekTarget(s, 1));
        assertEquals(-1, TextStage.Rules.seekTarget(s, 0));
        assertEquals(-1, TextStage.Rules.seekTarget(s, 3));
        assertEquals(-1, TextStage.Rules.seekTarget(null, 1));
    }

    @Test public void undoGoesBackOnlyOnTheSameItem() {
        assertEquals(42_000, TextStage.Rules.undoTarget("a", "a", 42_000));
        assertEquals(-1, TextStage.Rules.undoTarget("a", "b", 42_000));
        assertEquals(-1, TextStage.Rules.undoTarget("a", null, 42_000));
        assertEquals(-1, TextStage.Rules.undoTarget("a", "a", -1));
    }

    @Test public void theSnackbarSaysAboutUnlessHomeMeasuredAndNothingLocalMovedIt() throws Exception {
        TextModel measured = model("{\"source\":\"measured\",\"starts\":[null,0,5000]}");
        assertEquals("Playing from verse 2", TextStage.Rules.seekWords(measured, 2, false));
        assertEquals("Playing from about verse 2", TextStage.Rules.seekWords(measured, 2, true));
        TextModel estimated = model("{\"source\":\"estimated\"}");
        assertEquals("Playing from about verse 1", TextStage.Rules.seekWords(estimated, 1, false));
        assertNull(TextStage.Rules.seekWords(estimated, 0, false));
    }

    @Test public void homesAnchorsAreHomesStartsOnlyWhenAnchored() throws Exception {
        assertNotNull(TextStage.Rules.homeAnchors(model("{\"source\":\"anchored\",\"starts\":[null,0,5000]}")));
        assertNull(TextStage.Rules.homeAnchors(model("{\"source\":\"measured\",\"starts\":[null,0,5000]}")));
        assertNull(TextStage.Rules.homeAnchors(model("{\"source\":\"estimated\"}")));
        assertNull(TextStage.Rules.homeAnchors(null));
    }

    @Test public void theAnchorReplyIsRead() {
        TextStage.AnchorReply now = TextStage.Rules.anchorReply("{\"ok\":true,\"sent\":\"now\",\"timing\":{\"source\":\"anchored\",\"starts\":[null,0,4000]}}");
        assertEquals(TextStage.AnchorReply.Kind.NOW, now.kind);
        assertEquals("anchored", now.timing.optString("source"));
        assertEquals(TextWords.ANCHOR_OK, now.words());

        TextStage.AnchorReply nowNoTiming = TextStage.Rules.anchorReply("{\"ok\":true,\"sent\":\"now\",\"timing\":null}");
        assertEquals(TextStage.AnchorReply.Kind.NOW, nowNoTiming.kind);
        assertNull(nowNoTiming.timing);

        TextStage.AnchorReply queued = TextStage.Rules.anchorReply("{\"ok\":true,\"sent\":\"queued\"}");
        assertEquals(TextStage.AnchorReply.Kind.QUEUED, queued.kind);
        assertEquals(TextWords.ANCHOR_QUEUED, queued.words());
        assertEquals(TextStage.AnchorReply.Kind.QUEUED, TextStage.Rules.anchorReply("{\"ok\":true,\"sent\":\"queued\",\"maybeSent\":true}").kind);

        TextStage.AnchorReply refused = TextStage.Rules.anchorReply("{\"ok\":false,\"error\":\"refused\",\"refused\":true,\"why\":\"order\"}");
        assertEquals(TextStage.AnchorReply.Kind.REFUSED, refused.kind);
        assertEquals("order", refused.why);
        assertEquals(TextWords.ANCHOR_REFUSED, refused.words());

        assertEquals("emulator_read_only", TextStage.Rules.anchorReply("{\"ok\":false,\"error\":\"emulator_read_only\"}").why);
        assertEquals(TextStage.AnchorReply.Kind.REFUSED, TextStage.Rules.anchorReply("{\"ok\":false,\"error\":\"emulator_read_only\"}").kind);
        assertEquals(TextStage.AnchorReply.Kind.REFUSED, TextStage.Rules.anchorReply(null).kind);
        assertEquals("offline", TextStage.Rules.anchorReply(null).why);
        assertEquals(TextStage.AnchorReply.Kind.REFUSED, TextStage.Rules.anchorReply("garbage").kind);
    }

    @Test public void homesTimingReplacesTheModelsAndKeepsTheBlocks() throws Exception {
        TextModel m = model("{\"source\":\"estimated\"}");
        TextModel next = m.withTiming(new JSONObject("{\"source\":\"anchored\",\"starts\":[null,1000,7000]}"));
        assertEquals(TextModel.Source.ANCHORED, next.source);
        assertEquals(7_000, next.homeStarts[2]);
        assertEquals(m.blocks.size(), next.blocks.size());
        assertEquals(m.rev, next.rev);
        assertEquals(TextModel.Source.ESTIMATED, m.source);       // the old one is untouched
        assertEquals(m, m.withTiming(null));
    }
}
