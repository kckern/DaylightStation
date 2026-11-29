package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class VideoFitTest {
    private static final VideoFit.Insets NONE = new VideoFit.Insets(0, 0, 0, 0);

    @Test public void aSixteenByNineInA20by9WindowIsPillarboxedAndCentred() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 2400, 1080, NONE, 1920, 1080, 1f, 0);
        assertEquals(1920, b.width); assertEquals(1080, b.height);
        assertEquals(240, b.left); assertEquals(0, b.top);
    }

    @Test public void fitKeepsThePictureOutOfTheCutout() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 2400, 1080, new VideoFit.Insets(120, 0, 0, 0), 1920, 1080, 1f, 0);
        assertTrue("clear of the notch on the left", b.left >= 120);
        assertEquals("centred in what is left", b.left + b.width / 2, 120 + (2400 - 120) / 2, 1);
        assertTrue(b.left + b.width <= 2400);
    }

    @Test public void fillCoversTheWholeWindowAndCropsCentred() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FILL, 2400, 1080, new VideoFit.Insets(120, 0, 0, 0), 1920, 1080, 1f, 0);
        assertEquals(2400, b.width);
        assertEquals(1350, b.height);
        assertEquals(0, b.left);
        assertEquals(-135, b.top);
    }

    @Test public void aFourByThreeIsPillarboxedInFit() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 2400, 1080, NONE, 640, 480, 1f, 0);
        assertEquals(1440, b.width); assertEquals(1080, b.height); assertEquals(480, b.left);
    }

    @Test public void thePixelAspectRatioWidensTheFrame() {
        // 720x576 with a 16:15 pixel is 4:3 on screen, not 5:4.
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 2400, 1080, NONE, 720, 576, 16f / 15f, 0);
        assertEquals(1080 * 720 * (16f / 15f) / 576, b.width, 2);
    }

    @Test public void aQuarterTurnSwapsTheSides() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 2400, 1080, NONE, 1080, 1920, 1f, 90);
        assertEquals("a 1080x1920 turned a quarter is 16:9 on screen", 1920, b.width);
        assertEquals(1080, b.height);
    }

    @Test public void aVerticalClipFitsAWindowItsOwnShape() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 1080, 2400, NONE, 1080, 1920, 1f, 0);
        assertEquals(1080, b.width); assertEquals(1920, b.height); assertEquals(240, b.top);
    }

    @Test public void anUnknownSizeIsSixteenByNine() {
        VideoFit.Box b = VideoFit.place(VideoFit.Mode.FIT, 1600, 900, NONE, 0, 0, 1f, 0);
        assertEquals(1600, b.width); assertEquals(900, b.height);
    }

    @Test public void aPinchOutFillsAndAPinchInFitsAndASmallOneChangesNothing() {
        assertEquals(VideoFit.Mode.FILL, VideoFit.afterPinch(VideoFit.Mode.FIT, 1.2f));
        assertEquals(VideoFit.Mode.FIT, VideoFit.afterPinch(VideoFit.Mode.FILL, 0.8f));
        assertEquals(VideoFit.Mode.FIT, VideoFit.afterPinch(VideoFit.Mode.FIT, 1.02f));
        assertEquals(VideoFit.Mode.FILL, VideoFit.afterPinch(VideoFit.Mode.FILL, 0.98f));
    }

    @Test public void theChipsWords() {
        assertEquals("Zoomed to fill", VideoFit.chip(VideoFit.Mode.FILL));
        assertEquals("Original", VideoFit.chip(VideoFit.Mode.FIT));
    }

    @Test public void theChoiceIsRememberedPerKindNotPerVideo() {
        assertEquals("shared", VideoFit.prefKey("share:abc"));
        assertEquals("shared", VideoFit.prefKey("yt:xyz"));
        assertEquals("library", VideoFit.prefKey("plex:12"));
        assertEquals(VideoFit.prefKey("plex:12"), VideoFit.prefKey("plex:99"));
    }
}
