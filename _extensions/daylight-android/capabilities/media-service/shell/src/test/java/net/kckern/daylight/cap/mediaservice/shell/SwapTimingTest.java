package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** When the seamless upgrade switches from the stream to the file, and what happens when it cannot. */
public class SwapTimingTest {
    private static final SwapTiming.Step WAIT = SwapTiming.Step.WAIT, SEEK = SwapTiming.Step.SEEK,
            SWITCH = SwapTiming.Step.SWITCH, GIVE_UP = SwapTiming.Step.GIVE_UP;

    @Test public void aPlayingStreamIsMetALittleAhead() {
        assertEquals(41_500, SwapTiming.targetFor(40_000, true));
        assertEquals("paused: exactly where it stands", 40_000, SwapTiming.targetFor(40_000, false));
        assertEquals(0, SwapTiming.targetFor(-5, false));
    }

    @Test public void theSwitchWaitsForTheFileAndForTheStreamToArrive() {
        assertEquals("the file is not ready", WAIT, SwapTiming.decide(41_500, 40_000, true, false, 1_000));
        assertEquals("ready, the stream not there yet", WAIT, SwapTiming.decide(41_500, 40_800, true, true, 1_000));
        assertEquals("the stream arrived", SWITCH, SwapTiming.decide(41_500, 41_490, true, true, 1_000));
        assertEquals(SWITCH, SwapTiming.decide(41_500, 41_600, true, true, 1_000));
    }

    @Test public void aStreamThatRanPastThePlacePreparesAgainFurtherOn() {
        assertEquals(SEEK, SwapTiming.decide(41_500, 41_800, true, true, 3_000));
        assertEquals(SEEK, SwapTiming.decide(41_500, 41_800, true, false, 3_000));
    }

    @Test public void pausedOrStalledTheFileMustStandWhereTheStreamDoes() {
        assertEquals(SWITCH, SwapTiming.decide(40_000, 40_000, false, true, 500));
        assertEquals(WAIT, SwapTiming.decide(40_000, 40_000, false, false, 500));
        assertEquals("a seek while paused", SEEK, SwapTiming.decide(40_000, 90_000, false, true, 500));
        assertEquals("a stalled stream after the file was placed ahead", SEEK, SwapTiming.decide(41_500, 40_000, false, true, 500));
    }

    @Test public void notReadyInFifteenSecondsGivesUp() {
        assertEquals(15_000, SwapTiming.BUDGET_MS);
        assertEquals(GIVE_UP, SwapTiming.decide(41_500, 40_000, true, false, 15_001));
        assertEquals(WAIT, SwapTiming.decide(41_500, 40_000, true, false, 14_999));
    }

    @Test public void theNextLookIsTimedToTheArrival() {
        assertEquals(50, SwapTiming.nextLookMs(41_500, 40_000, true, false, 1f));
        assertEquals(50, SwapTiming.nextLookMs(41_500, 40_000, true, true, 1f));
        assertEquals(35, SwapTiming.nextLookMs(41_500, 41_450, true, true, 1f));
        assertEquals("faster speed arrives sooner", 17, SwapTiming.nextLookMs(41_500, 41_450, true, true, 2f));
        assertEquals(2, SwapTiming.nextLookMs(41_500, 41_499, true, true, 1f));
    }

    @Test public void aSwapThatCouldNotBeMadeIsTriedAgainOnTheNextFileReady() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        ShareRef job = ShareRef.of("s0123456789ab", null, -1);
        u.watch(job, true, 0);
        JSONObject streaming = new JSONObject().put("ok", true).put("result", "ok")
                .put("job", new JSONObject("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"progress\":0.5}"));
        JSONObject ready = new JSONObject().put("ok", true).put("result", "ok")
                .put("job", new JSONObject("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":true}"));
        u.onReply(streaming, 0);
        assertEquals(ShareUpgrade.Event.SWAP, u.onReply(ready, 10_000));
        u.swapFailed(25_000);
        assertTrue("the stream plays on: the mark and the inset stay", u.showing());
        assertTrue(u.inset());
        assertFalse(u.mayAsk(40_000));
        assertTrue(u.mayAsk(25_000 + ShareUpgrade.RETRY_MS));
        assertEquals(ShareUpgrade.Event.SWAP, u.onReply(ready, 56_000));
        assertEquals(ShareUpgrade.Event.CLEARED, u.swapped(56_100));
        assertEquals("file-ready", u.clearReason());
    }
}
