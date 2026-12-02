package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

public class TextAnchorStateTest {
    private static final String ID = "readalong:scripture/bom/rex/1";
    private static final long[] STARTS = { -1, 0, 10_000, 20_000, 30_000 };

    private static TextModel model(String timing) throws Exception {
        return TextModel.parse(new JSONObject("{\"id\":\"" + ID + "\",\"kind\":\"scripture\",\"title\":\"Alma 32\",\"rev\":\"r\","
                + "\"timing\":" + timing + ",\"blocks\":[{\"t\":\"heading\",\"text\":\"H\"},"
                + "{\"t\":\"verse\",\"n\":\"1\",\"chars\":10,\"lines\":[{\"text\":\"a\"}]},"
                + "{\"t\":\"verse\",\"n\":\"2\",\"chars\":10,\"lines\":[{\"text\":\"b\"}]},"
                + "{\"t\":\"verse\",\"n\":\"3\",\"chars\":10,\"lines\":[{\"text\":\"c\"}]},"
                + "{\"t\":\"verse\",\"n\":\"4\",\"chars\":10,\"lines\":[{\"text\":\"d\"}]}]}"));
    }

    private static TextModel estimated() throws Exception { return model("{\"source\":\"estimated\"}"); }

    private static TextStage.AnchorReply reply(String json) { return TextStage.Rules.anchorReply(json); }

    @Test public void anAnchorIsMadeWithItsDeltaAndAppliesAtOnce() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made made = s.make(m, ID, "scripture", STARTS, 2, 11_200);
        assertNotNull(made);
        assertTrue(made.accepted);
        assertEquals(1_200, made.deltaMs);
        assertEquals("r", made.rev);
        assertEquals(Long.valueOf(11_200), s.local(ID, m).get(2));
    }

    @Test public void nothingToAnchorOnAHeadingOrWithoutTiming() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        assertNull(s.make(estimated(), ID, "scripture", STARTS, 0, 5_000));
        assertNull(s.make(estimated(), ID, "scripture", null, 2, 5_000));
        assertNull(s.make(null, ID, "scripture", STARTS, 2, 5_000));
    }

    @Test public void anOutOfOrderAnchorIsRefusedWhereItIsMadeAndChangesNothing() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        s.make(m, ID, "scripture", STARTS, 3, 25_000);
        TextStage.Made bad = s.make(m, ID, "scripture", STARTS, 4, 24_000);
        assertFalse(bad.accepted);
        assertEquals(1, s.local(ID, m).size());
    }

    @Test public void homesOwnAnchorsRefuseADisorderedOneToo() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel anchored = model("{\"source\":\"anchored\",\"starts\":[null,null,null,15000,null]}");
        assertFalse(s.make(anchored, ID, "scripture", STARTS, 4, 14_000).accepted);
        assertTrue(s.make(anchored, ID, "scripture", STARTS, 4, 31_000).accepted);
    }

    @Test public void aRefusalTakesBackOnlyTheAnchorItWasAbout() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made first = s.make(m, ID, "scripture", STARTS, 2, 11_000);
        TextStage.Made second = s.make(m, ID, "scripture", STARTS, 2, 12_500);   // pressed again before the first answer
        TextAnchorState.Applied a = s.onReply(m, ID, first, reply("{\"ok\":false,\"refused\":true,\"why\":\"order\"}"));
        assertFalse(a.save);
        assertEquals(Long.valueOf(12_500), s.local(ID, m).get(2));    // the second press stands
        a = s.onReply(m, ID, second, reply("{\"ok\":false,\"refused\":true,\"why\":\"order\"}"));
        assertTrue(a.save);
        assertTrue(a.refit);
        assertTrue(s.local(ID, m).isEmpty());
    }

    @Test public void homeTakingItReplacesTheTimingAndForgetsWhatHomeHas() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made made = s.make(m, ID, "scripture", STARTS, 2, 11_000);
        TextAnchorState.Applied a = s.onReply(m, ID, made,
                reply("{\"ok\":true,\"sent\":\"now\",\"timing\":{\"source\":\"anchored\",\"starts\":[null,null,11000,null,null]}}"));
        assertEquals(TextModel.Source.ANCHORED, a.model.source);
        assertTrue(a.save);
        assertTrue(a.refit);
        assertTrue(s.local(ID, a.model).isEmpty());
    }

    @Test public void homeTakingTheFirstOfTwoPressesKeepsTheSecond() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made first = s.make(m, ID, "scripture", STARTS, 2, 11_000);
        s.make(m, ID, "scripture", STARTS, 2, 12_500);
        TextAnchorState.Applied a = s.onReply(m, ID, first,
                reply("{\"ok\":true,\"sent\":\"now\",\"timing\":{\"source\":\"anchored\",\"starts\":[null,null,11000,null,null]}}"));
        assertEquals(Long.valueOf(12_500), s.local(ID, a.model).get(2));   // home's 11 s is not the newest press
        assertTrue(a.refit);
    }

    @Test public void aQueuedAnchorStaysHere() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made made = s.make(m, ID, "scripture", STARTS, 2, 11_000);
        TextAnchorState.Applied a = s.onReply(m, ID, made, reply("{\"ok\":true,\"sent\":\"queued\"}"));
        assertSame(m, a.model);
        assertFalse(a.save);
        assertFalse(a.refit);
        assertEquals(1, s.local(ID, m).size());
        s.onReply(m, ID, made, reply(null));                // unanswered: waits too
        assertEquals(1, s.local(ID, m).size());
    }

    @Test public void aReplyForAnotherItemChangesOnlyTheStore() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        TextStage.Made made = s.make(m, ID, "scripture", STARTS, 2, 11_000);
        TextAnchorState.Applied a = s.onReply(null, "other:1", made, reply("{\"ok\":false,\"refused\":true,\"why\":\"order\"}"));
        assertTrue(a.save);
        assertFalse(a.refit);
        assertNull(a.model);
        assertTrue(s.local(ID, m).isEmpty());
    }

    @Test public void aRefusalSaidLaterClearsTheItemAndHomesTextForgetsWhatItHas() throws Exception {
        TextAnchorState s = new TextAnchorState(new TextAnchors());
        TextModel m = estimated();
        s.make(m, ID, "scripture", STARTS, 2, 11_000);
        assertTrue(s.onText(ID, m, true));
        assertTrue(s.local(ID, m).isEmpty());

        s.make(m, ID, "scripture", STARTS, 2, 11_000);
        s.make(m, ID, "scripture", STARTS, 3, 21_000);
        TextModel home = model("{\"source\":\"anchored\",\"starts\":[null,null,11000,null,null]}");
        assertTrue(s.onText(ID, home, false));
        assertEquals(1, s.local(ID, home).size());          // block 3 still waits
        assertFalse(s.onText(ID, home, false));
    }
}
