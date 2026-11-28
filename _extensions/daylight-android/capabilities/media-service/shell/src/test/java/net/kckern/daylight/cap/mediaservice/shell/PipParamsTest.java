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

    @Test public void autoEnterIsArmedOnlyWhileTheWindowWouldShowThePicture() {
        // setting, playing, hasVideo, stageIsArt, padShown, allowed, sdk
        assertTrue(PipParams.autoEnterArmed("pip", true, true, true, false, true, 31));
        assertTrue(PipParams.autoEnterArmed(null, true, true, true, false, true, 34));
        assertFalse("the queue or lyrics stage would be the window", PipParams.autoEnterArmed("pip", true, true, false, false, true, 31));
        assertFalse("the D-pad would be the window", PipParams.autoEnterArmed("pip", true, true, true, true, true, 31));
        assertFalse("the video stopped", PipParams.autoEnterArmed("pip", false, true, true, false, true, 31));
        assertFalse("music, or a screen target", PipParams.autoEnterArmed("pip", true, false, true, false, true, 31));
        assertFalse("pause", PipParams.autoEnterArmed("pause", true, true, true, false, true, 31));
        assertFalse("audio", PipParams.autoEnterArmed("audio", true, true, true, false, true, 31));
        assertFalse("not allowed", PipParams.autoEnterArmed("pip", true, true, true, false, false, 31));
        assertFalse("before Android 12", PipParams.autoEnterArmed("pip", true, true, true, false, true, 30));
    }

    @Test public void theStateTableIsExhaustiveAndOnlyOneRowArms() {
        int armed = 0;
        for (String s : new String[] { "pip", "pause", "audio" }) for (int bits = 0; bits < 32; bits++) {
            boolean playing = (bits & 1) != 0, video = (bits & 2) != 0, art = (bits & 4) != 0, pad = (bits & 8) != 0, ok = (bits & 16) != 0;
            if (PipParams.autoEnterArmed(s, playing, video, art, pad, ok, 33)) armed++;
        }
        assertEquals(1, armed);
    }
}
