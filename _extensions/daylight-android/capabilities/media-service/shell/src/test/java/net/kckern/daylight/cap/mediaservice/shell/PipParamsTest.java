package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PipParamsTest {
    @Test public void aWideVideoKeepsItsShape() {
        assertArrayEquals(new int[] { 1920, 1080 }, PipParams.ratio(1920, 1080, 1f));
    }

    @Test public void anUnknownSizeIsSixteenByNine() {
        assertArrayEquals(new int[] { 16, 9 }, PipParams.ratio(0, 0, 1f));
        assertArrayEquals(new int[] { 16, 9 }, PipParams.ratio(-1, 100, 1f));
    }

    @Test public void thePixelShapeCounts() {
        assertArrayEquals(new int[] { 1920, 1080 }, PipParams.ratio(1440, 1080, 4f / 3f));
    }

    @Test public void aTooWideVideoIsClampedToTwoThirtyNine() {
        assertArrayEquals(new int[] { 239, 100 }, PipParams.ratio(5000, 1000, 1f));
        assertArrayEquals("exactly the limit is kept as is", new int[] { 2390, 1000 }, PipParams.ratio(2390, 1000, 1f));
    }

    @Test public void aTooTallVideoIsClampedToOneToTwoThirtyNine() {
        assertArrayEquals(new int[] { 100, 239 }, PipParams.ratio(500, 5000, 1f));
    }

    @Test public void aTallVideoInRangeKeepsItsShape() {
        assertArrayEquals(new int[] { 1080, 1920 }, PipParams.ratio(1080, 1920, 1f));
    }

    @Test public void aNonsensePixelShapeIsOne() {
        assertArrayEquals(new int[] { 1920, 1080 }, PipParams.ratio(1920, 1080, 0f));
        assertArrayEquals(new int[] { 1920, 1080 }, PipParams.ratio(1920, 1080, Float.NaN));
    }

    @Test public void autoEnterNeedsAndroid12AndAVideoPlaying() {
        assertTrue(PipParams.autoEnter(31, true));
        assertTrue(PipParams.autoEnter(34, true));
        assertFalse(PipParams.autoEnter(30, true));
        assertFalse(PipParams.autoEnter(31, false));
    }

    @Test public void pipNeedsOreoAndTheFeature() {
        assertTrue(PipParams.allowed(26, true));
        assertFalse(PipParams.allowed(25, true));
        assertFalse(PipParams.allowed(33, false));
    }

    @Test public void theWindowsPlayButtonSaysWhatItWillDo() {
        assertEquals("Pause", PipParams.actionLabel(true));
        assertEquals("Play", PipParams.actionLabel(false));
    }
}
