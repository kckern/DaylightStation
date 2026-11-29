package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ScreenShareLandingTest {
    private static final ShareJobState.Kind FETCHING = ShareJobState.Kind.FETCHING, READY = ShareJobState.Kind.READY, STREAMING = ShareJobState.Kind.STREAMING;

    /** The screen already reports the shared item (it shows its intro) while the job still downloads: not landed. */
    @Test public void aScreenThatHoldsTheItemWhileTheJobDownloadsHasNotLanded() {
        assertFalse(ScreenShareLanding.landed(true, FETCHING, 0, -1));
        assertFalse(ScreenShareLanding.landed(true, FETCHING, 30_000, -1));
    }

    @Test public void readyWithTheScreenStillAtZeroIsStartingOnTheScreen() {
        assertFalse(ScreenShareLanding.landed(true, READY, 0, 2_000));
        assertEquals("Starting on Office\u2026", ShareWords.line(readyState(), false, "Office"));
    }

    private static ShareJobState readyState() {
        try { return ShareJobState.start().next(new org.json.JSONObject("{\"ok\":true,\"result\":\"ok\",\"job\":{\"state\":\"ready\"}}"), 1_000); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    @Test public void anAdvancingPositionLands() {
        assertTrue(ScreenShareLanding.landed(true, READY, 1_500, 4_000));
        assertTrue(ScreenShareLanding.landed(true, STREAMING, 800, 100));
    }

    /** A screen that publishes 0 for a share all along must not hold the frame for ever. */
    @Test public void aScreenStuckAtZeroLandsAfterTenSecondsReady() {
        assertFalse(ScreenShareLanding.landed(true, READY, 0, 9_999));
        assertTrue(ScreenShareLanding.landed(true, READY, 0, ScreenShareLanding.HAND_OVER_MS));
    }

    @Test public void notHoldingTheItemIsNotLanded() {
        assertFalse(ScreenShareLanding.landed(false, READY, 5_000, 5_000));
    }

    @Test public void theJobsProgressIsTheBarAndReadyIsFull() {
        assertEquals(0.4f, ScreenShareLanding.fraction(FETCHING, 0.4f), 0.001f);
        assertEquals(1f, ScreenShareLanding.fraction(READY, 0.4f), 0.001f);
        assertEquals(1f, ScreenShareLanding.fraction(STREAMING, 0.4f), 0.001f);
        assertEquals(0f, ScreenShareLanding.fraction(ShareJobState.Kind.UNREACHABLE, 0.4f), 0.001f);
    }
}
