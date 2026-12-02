package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class FollowScrollTest {
    @Test public void aHandScrollHoldsUntilBackForReading() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        assertTrue(f.following(0));
        f.userScrolled(1_000);
        assertFalse(f.following(600_000));                 // no timer
        assertEquals(599_000, f.resume("chip", 600_000));   // heldMs; following again
        assertTrue(f.following(600_001));
        assertEquals(-1, f.resume("seek", 600_002));        // not held: nothing to report
    }

    @Test public void aSecondScrollWhileHeldKeepsTheFirstMoment() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        f.userScrolled(1_000);
        f.userScrolled(50_000);
        assertEquals(99_000, f.resume("in-view", 100_000));
    }

    @Test public void lyricsHoldFourSeconds() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.TIMER);
        f.userScrolled(1_000);
        assertFalse(f.following(4_999));
        assertTrue(f.following(5_000));
    }

    /** As LyricsView did before: following from the start, and every touch event pushes the hold out 4 s from itself. */
    @Test public void lyricsHoldMatchesTheOldRule() {
        assertEquals(4_000, FollowScroll.HOLD_TIMER_MS);
        FollowScroll f = new FollowScroll(FollowScroll.Hold.TIMER);
        assertTrue("never touched: follows", f.following(0));
        f.userScrolled(1_000);
        f.userScrolled(3_000);
        assertFalse(f.following(6_999));
        assertTrue(f.following(7_000));
        f.userScrolled(10_000);
        assertFalse(f.following(13_999));
        assertTrue(f.following(14_000));
    }

    @Test public void aTapRightAfterAScrollIsIgnored() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        assertTrue("no scroll yet", f.tapAllowed(0));
        f.scrollEnded(1_000);
        assertFalse(f.tapAllowed(1_299));
        assertTrue(f.tapAllowed(1_300));
    }

    @Test public void theMarkSitsAThirdDownAndMovesWithinATallBlock() {
        assertEquals(700, FollowScroll.targetY(1_000, 200, 900, 0f));          // short block: top at a third
        assertEquals(1_000 - 300 + 600, FollowScroll.targetY(1_000, 1_200, 900, 0.5f)); // tall block: half of it read
        assertEquals("never above the top", 0, FollowScroll.targetY(100, 50, 900, 0f));
        assertEquals("fraction clamped", 1_000 - 300 + 1_200, FollowScroll.targetY(1_000, 1_200, 900, 3f));
    }

    @Test public void theChipPointsToTheMark() {
        assertEquals(FollowScroll.Chip.NONE, FollowScroll.chip(true, 100, 200, 0, 900));
        assertEquals(FollowScroll.Chip.DOWN, FollowScroll.chip(false, 2_000, 2_100, 0, 900));
        assertEquals(FollowScroll.Chip.UP, FollowScroll.chip(false, 100, 200, 1_000, 900));
        assertEquals(FollowScroll.Chip.NONE, FollowScroll.chip(false, 100, 200, 0, 900));   // in view: the caller resumes
    }
}
