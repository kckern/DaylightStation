package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PendingSeekTest {
    private static final long T = 80_000;   // seek to 1:20

    /** The screen has not finished seeking: its snapshot still says the old place, which must not pull the bar back. */
    @Test public void aSnapshotAtTheOldPlaceIsHeldAtTheTarget() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        assertTrue(s.held(1_000));
        assertEquals(T, s.shown(10_000, 2_000));
        s.onSnapshot(10_500, "playing", 3_000);
        assertTrue(s.held(3_000));
        assertEquals("the label stays at the target", T, s.shown(10_500, 3_000));
        assertEquals("Seeking to 1:20…", s.line(3_000));
    }

    @Test public void aSnapshotNearTheTargetReleasesAndTrackingResumesThere() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.onSnapshot(78_500, "playing", 4_000);
        assertFalse(s.held(4_000));
        assertEquals("the screen's own word from now", 78_500, s.shown(78_500, 4_000));
        assertEquals("", s.line(4_000));
        s.begin(T, 5_000);
        s.onSnapshot(82_500, "paused", 6_000);
        assertFalse("a paused screen near the target has arrived too (within 3 s each way)", s.held(6_000));
    }

    @Test public void aScreenThatIsBufferingKeepsTheHoldEvenNearTheTarget() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.onSnapshot(80_000, "buffering", 3_000);
        assertTrue(s.held(3_000));
        s.onSnapshot(80_000, "loading", 5_000);
        assertTrue(s.held(5_000));
        s.onSnapshot(80_400, "playing", 6_000);
        assertFalse(s.held(6_000));
    }

    @Test public void aSecondSeekReplacesTheTarget() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.begin(30_000, 2_000);
        assertEquals(30_000, s.shown(10_000, 2_500));
        s.onSnapshot(80_000, "playing", 3_000);
        assertTrue("the first target no longer releases it", s.held(3_000));
        s.onSnapshot(30_200, "playing", 4_000);
        assertFalse(s.held(4_000));
    }

    @Test public void aScreenThatNeverMovesTimesOutWithAPlainLineForAFewSeconds() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.onSnapshot(10_000, "playing", 14_000);
        assertTrue(s.held(14_000));
        s.onSnapshot(10_000, "playing", 17_000);
        assertFalse("after 15 s the screen's own position is shown again", s.held(17_000));
        assertEquals(10_000, s.shown(10_000, 17_000));
        assertEquals("never acknowledged", "The screen didn\u2019t answer", s.line(17_000));
        assertEquals("", s.line(17_000 + PendingSeek.LINE_MS + 1));
    }

    @Test public void bufferingExtendsTheWaitButNotWithoutEnd() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 0);
        s.onSnapshot(10_000, "buffering", 14_000);
        assertTrue(s.held(18_000));
        s.onSnapshot(10_000, "buffering", 29_000);
        s.onSnapshot(10_000, "buffering", 31_000);
        assertFalse("never past 30 s", s.held(31_000));
    }

    @Test public void nothingPendingChangesNothing() {
        PendingSeek s = new PendingSeek();
        assertFalse(s.held(0));
        assertEquals(12_345, s.shown(12_345, 0));
        assertEquals("", s.line(0));
        s.onSnapshot(5_000, "playing", 10);
        assertFalse(s.held(10));
    }

    @Test public void theTimeIsAClock() {
        assertEquals("1:20", PendingSeek.clock(80_000));
        assertEquals("1:02:03", PendingSeek.clock(3_723_000));
        assertEquals("0:00", PendingSeek.clock(-5));
    }

    @Test public void anAckedSeekWithPositionsStuckAtZeroHoldsTheTargetAndAdvancesFromIt() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.intent(1_000).acknowledged();
        s.onSnapshot(0, "playing", 2_000);
        s.onSnapshot(0, "playing", 6_000);
        assertFalse("no cue, no failure line", s.open(6_000));
        assertTrue(s.unconfirmed(6_000));
        assertEquals("", s.line(6_000));
        long at6 = s.shown(0, 6_000), at9 = s.shown(0, 9_000);
        assertEquals(3_000, at9 - at6);
        assertTrue("from the target", at6 >= T);
    }

    @Test public void anAckedSeekWithAnAdvancingReportElsewhereIsContradicted() {
        PendingSeek s = new PendingSeek();
        s.begin(T, 1_000);
        s.intent(1_000).acknowledged();
        s.onSnapshot(10_000, "playing", 3_000);
        s.onSnapshot(14_000, "playing", 8_000);
        assertEquals("The screen didn\u2019t move to 1:20", s.line(8_000));
    }
}
