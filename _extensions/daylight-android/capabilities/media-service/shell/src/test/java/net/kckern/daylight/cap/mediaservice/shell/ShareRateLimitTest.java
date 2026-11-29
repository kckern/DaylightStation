package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ShareRateLimitTest {
    @Test public void aLimitedAnswerIsNoErrorAndPausesTheRunsPoll() throws Exception {
        ShareStart start = ShareStart.of("pl-1a2b3c4d", "office", "T", null, null, 0);
        ShareRun run = new ShareRun(start, 0);
        ShareRun.Step step = run.onReply(new JSONObject("{\"ok\":true,\"result\":\"limited\",\"retryAfterMs\":60000}"), 1000);
        assertEquals(ShareRun.Act.NONE, step.act);
        assertEquals(60000, step.delayMs);
        assertFalse(run.failed());
        assertEquals(ShareJobState.Kind.FETCHING, run.state().kind);
        assertEquals("no error streak counted", 0, run.state().errors);
    }

    @Test public void theItemFrameAsksNothingUntilRetryAfterHasPassed() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer("share:pl-1a2b3c4d:2", false, true, 0);
        assertTrue(f.mayAsk(0));
        f.onReply(new JSONObject("{\"ok\":true,\"result\":\"limited\",\"retryAfterMs\":60000}"), 1000);
        assertFalse(f.mayAsk(30_000));
        assertTrue(f.mayAsk(61_001));
        assertTrue("the frame stays", f.active());
    }
}
