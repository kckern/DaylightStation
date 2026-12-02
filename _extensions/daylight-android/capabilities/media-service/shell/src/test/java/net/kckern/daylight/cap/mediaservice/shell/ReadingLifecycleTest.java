package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ReadingLifecycleTest {
    @Test public void screenStaysOnWhileReadingAndAMinuteAfterAPause() {
        assertTrue(ReadingLifecycle.keepsScreenOn(true, true, -1, 0));
        assertTrue(ReadingLifecycle.keepsScreenOn(true, false, 10_000, 69_999));
        assertFalse(ReadingLifecycle.keepsScreenOn(true, false, 10_000, 70_000));
        assertFalse(ReadingLifecycle.keepsScreenOn(false, true, -1, 0));
    }

    @Test public void stoppedWithNoPauseMomentSleeps() {
        assertFalse(ReadingLifecycle.keepsScreenOn(true, false, -1, 5_000));
        assertFalse("text not in view after a pause", ReadingLifecycle.keepsScreenOn(false, false, 10_000, 10_001));
    }

    @Test public void oneDecisionForVideoAndReading() {
        assertTrue("a video in view keeps it on", ReadingLifecycle.screenOn(true, false, false, -1, 0));
        assertTrue("reading and playing", ReadingLifecycle.screenOn(false, true, true, -1, 0));
        assertTrue("reading, paused 30 s ago", ReadingLifecycle.screenOn(false, true, false, 10_000, 40_000));
        assertFalse("reading, paused over a minute ago", ReadingLifecycle.screenOn(false, true, false, 10_000, 70_000));
        assertFalse("the cover stage, playing", ReadingLifecycle.screenOn(false, false, true, -1, 0));
        assertTrue("a picture over the text: either rule is enough", ReadingLifecycle.screenOn(true, true, false, -1, 0));
    }

    @Test public void thePauseMomentIsTheEdgeFromPlaying() {
        assertEquals(-1, ReadingLifecycle.pausedAt(false, true, 5_000, 9_000));        // playing: no pause to count from
        assertEquals(9_000, ReadingLifecycle.pausedAt(true, false, -1, 9_000));        // it just paused
        assertEquals(9_000, ReadingLifecycle.pausedAt(false, false, 9_000, 30_000));   // still paused: the same moment
        assertEquals(-1, ReadingLifecycle.pausedAt(false, false, -1, 30_000));         // never seen playing: no moment
    }

    @Test public void comingBackToAPausedReadingGivesNoFreshMinute() {
        // the seed on return: not an edge, so the pause moment stays what it was (or none)
        assertEquals(10_000, ReadingLifecycle.pausedAt(false, false, 10_000, 500_000));
        assertEquals(-1, ReadingLifecycle.pausedAt(false, false, -1, 500_000));
        assertFalse(ReadingLifecycle.screenOn(false, true, false,
                ReadingLifecycle.pausedAt(false, false, 10_000, 500_000), 500_000));
    }
}
