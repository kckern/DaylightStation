package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class RemoteProgressTest {
    /** A screen that publishes position 0 for a share while it plays: the bar still moves, from when playing was first seen. */
    @Test public void aPlayingItemReportingZeroIsCarriedForward() {
        RemoteProgress p = new RemoteProgress();
        p.onAnswer("q1", true, 0, 1_000);
        assertTrue(p.moving());
        assertEquals(0, p.positionAt(1_000, 0, 1_000, 213_000));
        p.onAnswer("q1", true, 0, 3_000);
        p.onAnswer("q1", true, 0, 5_000);
        assertTrue("still carried, not stalled", p.moving());
        assertEquals("4 s of playing, never 0:00", 4_000, p.positionAt(5_000, 0, 5_000, 213_000));
        assertEquals(6_500, p.positionAt(7_500, 0, 5_000, 213_000));
    }

    @Test public void aRealPositionIsTheSnapshotsPlusTheTimeSince() {
        RemoteProgress p = new RemoteProgress();
        p.onAnswer("q1", true, 10_000, 1_000);
        assertEquals(12_000, p.positionAt(3_000, 10_000, 1_000, 213_000));
        p.onAnswer("q1", true, 14_000, 5_000);
        assertTrue(p.moving());
    }

    @Test public void aPositionThatStaysPutWhilePlayingIsShownStuck() {
        RemoteProgress p = new RemoteProgress();
        p.onAnswer("q1", true, 10_000, 1_000);
        p.onAnswer("q1", true, 10_000, 3_000);
        assertFalse(p.moving());
        assertEquals(10_000, p.positionAt(9_000, 10_000, 3_000, 213_000));
    }

    @Test public void pausedAtZeroStaysAtZeroAndANewItemStartsOver() {
        RemoteProgress p = new RemoteProgress();
        p.onAnswer("q1", false, 0, 1_000);
        assertFalse(p.moving());
        assertEquals(0, p.positionAt(9_000, 0, 1_000, 213_000));
        p.onAnswer("q1", true, 0, 2_000);
        p.onAnswer("q2", true, 0, 8_000);
        assertEquals("a new item counts from its own first answer", 1_000, p.positionAt(9_000, 0, 8_000, 213_000));
    }

    @Test public void theCarriedPositionNeverPassesTheEnd() {
        RemoteProgress p = new RemoteProgress();
        p.onAnswer("q1", true, 0, 0);
        assertEquals(213_000, p.positionAt(10_000_000, 0, 0, 213_000));
    }
}
