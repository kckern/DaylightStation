package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;


public class ReadingLayoutTest {
    @Test public void restoresByBlockNotPixel() {
        int[] tops = {0, 100, 400, 900}; int[] heights = {100, 300, 500, 200};
        ReadingLayout.Anchor a = ReadingLayout.anchorAt(tops, heights, 250);
        assertEquals(1, a.block); assertEquals(0.5f, a.fraction, 0.001f);
        int[] newTops = {0, 150, 700, 1500}; int[] newHeights = {150, 550, 800, 300};
        assertEquals(425, ReadingLayout.scrollFor(a, newTops, newHeights));
    }

    @Test public void anAnchorAboveTheFirstBlockIsTheTop() {
        int[] tops = {24, 124}; int[] heights = {100, 100};
        ReadingLayout.Anchor a = ReadingLayout.anchorAt(tops, heights, 10);
        assertSame(ReadingLayout.Anchor.TOP, a);
        assertEquals(0, ReadingLayout.scrollFor(a, new int[] {40, 200}, new int[] {160, 100}));
        assertSame(ReadingLayout.Anchor.TOP, ReadingLayout.anchorAt(new int[0], new int[0], 300));
    }

    @Test public void anAnchorInAGapBelongsToTheBlockAbove() {
        // block 0 ends at 100, block 1 starts at 120 (a margin between them)
        ReadingLayout.Anchor a = ReadingLayout.anchorAt(new int[] {0, 120}, new int[] {100, 100}, 110);
        assertEquals(0, a.block); assertEquals(1f, a.fraction, 0.001f);
    }

    @Test public void anAnchorPastTheNewTextIsClampedToItsLastBlock() {
        ReadingLayout.Anchor a = new ReadingLayout.Anchor(5, 0.5f);
        assertEquals(250, ReadingLayout.scrollFor(a, new int[] {0, 200}, new int[] {100, 100}));
    }

    @Test public void bodySizeKeepsTheMarkedBlockInPlace() {
        // the marked block was 300 px from the top of the view; after reflow its top is at 1200
        assertEquals(900, ReadingLayout.keepOnScreen(1_200, 300));
        assertEquals(0, ReadingLayout.keepOnScreen(100, 300));
    }

    @Test public void theViewMovesOnlyWhenFollowingAndOnlyGlidesOnANewMark() {
        assertEquals(ReadingLayout.Move.NONE, ReadingLayout.move(false, true, true, false, 0, 500));
        assertEquals(ReadingLayout.Move.GLIDE, ReadingLayout.move(true, true, true, false, 0, 500));
        assertEquals(ReadingLayout.Move.JUMP, ReadingLayout.move(true, true, false, false, 0, 500));
        // the same short block: stays put (paused, or a size change kept it where it was)
        assertEquals(ReadingLayout.Move.NONE, ReadingLayout.move(true, false, true, false, 0, 500));
        // the same tall block: steps within it
        assertEquals(ReadingLayout.Move.JUMP, ReadingLayout.move(true, false, true, true, 480, 500));
        assertEquals(ReadingLayout.Move.NONE, ReadingLayout.move(true, true, true, true, 500, 500));
    }

    @Test public void hymnLinesShareTheStanzaEqually() {
        assertEquals(0, ReadingLayout.lineOf(0f, 4));
        assertEquals(1, ReadingLayout.lineOf(0.25f, 4));
        assertEquals(2, ReadingLayout.lineOf(0.74f, 4));
        assertEquals(3, ReadingLayout.lineOf(1f, 4));
        assertEquals(0, ReadingLayout.lineOf(Float.NaN, 4));
        assertEquals(0, ReadingLayout.lineOf(0.5f, 0));
    }

    @Test public void linesJoinWithTheirStartsAndAnIndentIsAnEmSpace() throws Exception {
        TextModel m = TextModel.parse(new JSONObject("{\"kind\":\"poem\",\"blocks\":[{\"t\":\"stanza\",\"n\":1,\"lines\":["
                + "{\"text\":\"Two roads\"},{\"text\":\"diverged\",\"indent\":true},{\"text\":\"in a wood\"}]}]}"));
        ReadingLayout.Joined j = ReadingLayout.join(m.blocks.get(0).lines);
        assertEquals("Two roads\n diverged\nin a wood", j.text);
        assertArrayEquals(new int[] {0, 10, 20}, j.starts);
        assertArrayEquals(new int[] {9, 19, 29}, j.ends);
    }

    @Test public void numbersHangForVersesAndHymnStanzasOnly() {
        assertTrue(ReadingLayout.numbered("scripture", "verse"));
        assertTrue(ReadingLayout.numbered("hymn", "stanza"));
        assertFalse(ReadingLayout.numbered("poem", "stanza"));
        assertFalse(ReadingLayout.numbered("talk", "para"));
        assertFalse(ReadingLayout.numbered("scripture", "heading"));
    }

    @Test public void theGutterIsAsWideAsTheWidestNumber() throws Exception {
        TextModel m = TextModel.parse(new JSONObject("{\"kind\":\"scripture\",\"blocks\":["
                + "{\"t\":\"heading\",\"text\":\"Chapter 119\"},"
                + "{\"t\":\"verse\",\"n\":\"9\",\"lines\":[{\"text\":\"a\"}]},"
                + "{\"t\":\"verse\",\"n\":\"176\",\"lines\":[{\"text\":\"b\"}]}]}"));
        assertEquals("176", ReadingLayout.widestNumber(m));
        TextModel talk = TextModel.parse(new JSONObject("{\"kind\":\"talk\",\"blocks\":[{\"t\":\"para\",\"lines\":[{\"text\":\"a\"}]}]}"));
        assertEquals("", ReadingLayout.widestNumber(talk));
    }

    @Test public void sizesFollowTheBody() {
        assertEquals(13, ReadingLayout.numberSp(19));
        assertEquals(12, ReadingLayout.numberSp(15));
        assertEquals(29, ReadingLayout.hangPx(19.4f));
    }

    @Test public void serifForEveryKindButHymns() {
        assertTrue(ReadingLayout.serif("scripture"));
        assertTrue(ReadingLayout.serif("talk"));
        assertTrue(ReadingLayout.serif("poem"));
        assertFalse(ReadingLayout.serif("hymn"));
    }

    @Test public void notesAreCaptionsOnlyForADateLine() {
        assertTrue(ReadingLayout.captionNote("subtitle"));
        assertFalse(ReadingLayout.captionNote("summary"));
        assertFalse(ReadingLayout.captionNote("something-new"));
    }

    @Test public void theMarkedBlockSaysNowReading() throws Exception {
        TextModel m = TextModel.parse(new JSONObject("{\"kind\":\"scripture\",\"blocks\":["
                + "{\"t\":\"heading\",\"text\":\"Some Success\"},"
                + "{\"t\":\"verse\",\"n\":\"21\",\"lines\":[{\"text\":\"And now\"},{\"text\":\"as I said\"}]},"
                + "{\"t\":\"note\",\"role\":\"odd\",\"text\":\"A note\"}]}"));
        assertEquals("Some Success", ReadingLayout.description(m, 0, false));
        assertEquals("21 And now as I said", ReadingLayout.description(m, 1, false));
        assertEquals("Now reading, 21 And now as I said", ReadingLayout.description(m, 1, true));
        assertEquals("A note", ReadingLayout.description(m, 2, false));
        assertEquals("", ReadingLayout.description(m, 9, false));
    }

    @Test public void topsAreSafeWhenEmpty() {
        assertEquals(0, ReadingLayout.scrollFor(new ReadingLayout.Anchor(0, 0.5f), new int[0], new int[0]));
    }

    @Test public void aDragPastSlopHoldsOnceAndReportsTheChange() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        ReadingLayout.Hand h = new ReadingLayout.Hand(f);
        h.down(1_000);
        assertTrue(h.dragged(1_050));          // following → held
        assertFalse(f.following(1_060));
        assertFalse(h.dragged(1_070));         // the same drag: no second change
        h.up(1_100);
        h.idle(1_200);
        assertFalse(f.tapAllowed(1_400));      // 200 ms after the scroll came to rest
        assertTrue(f.tapAllowed(1_500));
    }

    @Test public void aFingerStoppingAFlingEndsTheScrollSoItsTapIsIgnored() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        ReadingLayout.Hand h = new ReadingLayout.Hand(f);
        h.down(0); h.dragged(10); h.up(100);   // a fling goes on
        h.down(400);                           // the finger lands on the moving text
        assertFalse(f.tapAllowed(450));        // its tap is not a seek
        assertTrue(f.tapAllowed(700));
    }

    @Test public void onlyAHandScrollBringsTheMarkBack() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        ReadingLayout.Hand h = new ReadingLayout.Hand(f);
        h.down(0); h.dragged(10);
        assertEquals(-1, h.scrolled(false, 20));     // the mark's top left the view
        h.up(30); h.idle(200);
        // the reading moves the mark into view on its own: not a hand scroll, still held
        assertEquals(-1, h.scrolled(true, 5_000));
        assertFalse(f.following(5_001));
        h.down(6_000); h.dragged(6_010);
        assertEquals(-1, h.scrolled(false, 6_020));
        long held = h.scrolled(true, 6_030);         // scrolled back by hand
        assertEquals(6_020, held);                   // held since the first drag at 10
        assertTrue(f.following(6_031));
        assertEquals(-1, h.scrolled(true, 6_040));   // the rest of that fling no longer counts
    }

    @Test public void aMoveAfterResumingByHandHoldsAgain() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        ReadingLayout.Hand h = new ReadingLayout.Hand(f);
        h.down(0); h.dragged(10);
        h.scrolled(false, 20);
        assertTrue(h.scrolled(true, 30) >= 0);
        h.up(40);
        h.down(1_000);
        assertTrue(h.dragged(1_010));
    }
}
