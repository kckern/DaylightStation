package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import net.kckern.daylight.shellkit.FailureWords.Cause;

import org.junit.Test;

public class VideoPageTest {
    @Test public void aLevelNotYetAnsweredIsLoadingNeverEmpty() {
        assertEquals(VideoPage.State.LOADING, VideoPage.state(false, false, 0, null));
        assertEquals(VideoPage.State.LOADING, VideoPage.state(false, true, 0, null));
    }

    @Test public void anAnswerWithRowsIsReadyAndWithNoneIsPlainlyEmpty() {
        assertEquals(VideoPage.State.READY, VideoPage.state(true, true, 3, null));
        assertEquals(VideoPage.State.EMPTY, VideoPage.state(true, true, 0, null));
    }

    @Test public void homeAwayNeedsAConnectionWithAWayToTryAgain() {
        assertEquals(VideoPage.State.NEEDS_CONNECTION, VideoPage.state(true, false, 0, Cause.OFFLINE));
        assertEquals(VideoPage.State.NEEDS_CONNECTION, VideoPage.state(true, false, 0, Cause.HOME_SLOW));
        assertEquals("Needs a connection", VideoPage.words(Cause.OFFLINE));
        assertEquals("Needs a connection \u00b7 Home isn't answering", VideoPage.words(Cause.HOME_SLOW));
        assertTrue(VideoPage.canTryAgain(Cause.OFFLINE));
        assertTrue(VideoPage.canTryAgain(Cause.HOME_SLOW));
    }

    @Test public void aRefusalOrANotFoundIsFailedInHomesOwnWords() {
        assertEquals(VideoPage.State.FAILED, VideoPage.state(true, false, 0, Cause.NOT_FOUND));
        assertEquals(VideoPage.State.FAILED, VideoPage.state(true, false, 0, Cause.REFUSED));
        assertEquals("Not found at home", VideoPage.words(Cause.NOT_FOUND));
        assertFalse(VideoPage.canTryAgain(Cause.REFUSED));
    }

    @Test public void homeStartingIsLoadingNotAFailure() {
        assertEquals(VideoPage.State.LOADING, VideoPage.state(true, false, 0, Cause.STARTING));
    }

    /** The network state is known: with none, a video level does not wait out the long read before saying it needs a connection. */
    @Test public void aVideoLevelDoesNotWaitLongWhenTheNetworkIsDown() {
        assertTrue(VideoPage.waitMs(false, 12_000) <= 3_000);
        assertEquals(12_000, VideoPage.waitMs(true, 12_000));
    }
}
