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
}
