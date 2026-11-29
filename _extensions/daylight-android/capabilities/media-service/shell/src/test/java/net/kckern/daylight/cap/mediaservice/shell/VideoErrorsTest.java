package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class VideoErrorsTest {
    private static final String LINE = "This item won't play";

    @Test public void aVideoErrorIsShownOnceOnTheStageNotAlsoBelow() {
        assertEquals("", VideoErrors.lineBelow(VideoStage.State.ERROR, LINE));
        assertTrue(VideoErrors.stageSaysIt(VideoStage.State.ERROR));
    }

    @Test public void otherStatesKeepTheLineBelowAndNoOverlay() {
        for (VideoStage.State s : VideoStage.State.values()) {
            if (s == VideoStage.State.ERROR) continue;
            assertEquals(LINE, VideoErrors.lineBelow(s, LINE));
            assertFalse(VideoErrors.stageSaysIt(s));
        }
    }

    @Test public void aMusicErrorStillShowsBelow() {
        assertEquals(LINE, VideoErrors.lineBelow(VideoStage.State.HIDDEN, LINE));
    }

    @Test public void theSurfaceGoesWhileTheOverlayIsUp() {
        assertFalse(VideoErrors.surfaceShows(VideoStage.State.ERROR));
        assertFalse(VideoErrors.surfaceShows(VideoStage.State.HIDDEN));
        assertTrue(VideoErrors.surfaceShows(VideoStage.State.POSTER));
        assertTrue(VideoErrors.surfaceShows(VideoStage.State.PLAYING));
        assertTrue(VideoErrors.surfaceShows(VideoStage.State.BUFFERING));
    }
}
