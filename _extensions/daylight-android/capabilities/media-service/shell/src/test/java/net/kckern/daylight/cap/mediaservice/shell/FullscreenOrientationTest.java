package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class FullscreenOrientationTest {
    @Test public void aWideVideoLocksEitherLandscape() {
        assertEquals(FullscreenOrientation.Lock.SENSOR_LANDSCAPE, FullscreenOrientation.onEnter(1920, 1080));
        assertEquals("unknown size: taken as wide", FullscreenOrientation.Lock.SENSOR_LANDSCAPE, FullscreenOrientation.onEnter(0, 0));
    }

    @Test public void aVerticalClipStaysInPortrait() {
        assertEquals(FullscreenOrientation.Lock.NONE, FullscreenOrientation.onEnter(1080, 1920));
    }

    @Test public void turningToPortraitLeavesFullscreenOnlyWhenNotLocked() {
        assertTrue(FullscreenOrientation.exitsOnPortrait(false, false, 1920, 1080));
        assertFalse("locked by the person's own request", FullscreenOrientation.exitsOnPortrait(true, false, 1920, 1080));
        assertFalse("a vertical clip is fullscreen in portrait", FullscreenOrientation.exitsOnPortrait(false, false, 1080, 1920));
        assertFalse("already landscape: nothing turned", FullscreenOrientation.exitsOnPortrait(false, true, 1920, 1080));
    }
}
