package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ProgressGuardTest {
    @Test public void nothingIsPostedOnlyInADebugBuildWithTheSwitchOn() {
        assertTrue(ProgressGuard.suppressed(true, true, false));
        assertTrue(ProgressGuard.suppressed(true, false, true));
        assertFalse(ProgressGuard.suppressed(true, false, false));
    }

    @Test public void aReleaseBuildNeverSuppressesWhateverIsSet() {
        assertFalse(ProgressGuard.suppressed(false, true, true));
        assertFalse(ProgressGuard.suppressed(false, true, false));
        assertFalse(ProgressGuard.suppressed(false, false, true));
    }
}
