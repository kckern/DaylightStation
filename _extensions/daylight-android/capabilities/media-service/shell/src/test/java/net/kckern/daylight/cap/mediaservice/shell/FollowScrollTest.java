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

    @Test public void theChipPointsToTheMarksTop() {
        assertEquals(FollowScroll.Chip.NONE, FollowScroll.chip(true, 100, 0, 900));
        assertEquals(FollowScroll.Chip.DOWN, FollowScroll.chip(false, 2_000, 0, 900));
        assertEquals(FollowScroll.Chip.DOWN, FollowScroll.chip(false, 900, 0, 900));    // top just below the window
        assertEquals(FollowScroll.Chip.UP, FollowScroll.chip(false, 100, 1_000, 900));
        assertEquals("a tall block whose top is above stays UP", FollowScroll.Chip.UP, FollowScroll.chip(false, 500, 1_000, 900));
        assertEquals(FollowScroll.Chip.NONE, FollowScroll.chip(false, 100, 0, 900));    // top in view
        assertTrue(FollowScroll.topInView(1_000, 1_000, 900));
        assertFalse(FollowScroll.topInView(1_900, 1_000, 900));
        assertFalse(FollowScroll.topInView(999, 1_000, 900));
    }

    @Test public void aSmallScrollThatKeepsTheMarkInViewKeepsTheHold() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        f.userScrolled(1_000);
        assertFalse(f.markInView(true, 1_100));
        assertFalse(f.markInView(true, 2_000));
        assertFalse(f.following(2_001));
    }

    @Test public void scrollingAwayAndBackResumesOnce() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        f.userScrolled(1_000);
        assertFalse(f.markInView(false, 1_500));
        assertFalse(f.markInView(false, 2_000));
        assertTrue(f.markInView(true, 3_000));
        assertTrue(f.following(3_001));
        assertFalse("already following: no second resume", f.markInView(true, 3_002));
        f.userScrolled(4_000);
        assertFalse("a new hold starts with the mark in view", f.markInView(true, 4_100));
        assertFalse(f.following(4_101));
    }

    @Test public void aTallBlockResumesWhenItsTopComesBack() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
        // reading the middle of a block taller than the view: its top is above the window
        f.userScrolled(1_000);
        assertFalse(f.markInView(FollowScroll.topInView(0, 1_200, 900), 1_100));
        assertFalse(f.markInView(FollowScroll.topInView(0, 600, 900), 1_200));
        assertTrue(f.markInView(FollowScroll.topInView(0, 0, 900), 1_300));
        assertTrue(f.following(1_301));
    }

    @Test public void lyricsNeverResumeByView() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.TIMER);
        f.userScrolled(1_000);
        f.markInView(false, 1_100);
        assertFalse(f.markInView(true, 1_200));
        assertFalse(f.following(1_300));
    }

    @Test public void aTimerHoldReportsFromItsFirstTouch() {
        FollowScroll f = new FollowScroll(FollowScroll.Hold.TIMER);
        f.userScrolled(1_000);
        f.userScrolled(3_000);
        assertEquals(2_000, f.resume("seek", 3_000));
        assertTrue(f.following(3_001));
    }
}
