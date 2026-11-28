package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ShareJobStateTest {
    private static JSONObject ok(String job) throws Exception {
        return new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(job));
    }

    private static JSONObject result(String r) throws Exception { return new JSONObject().put("ok", true).put("result", r); }

    private static ShareJobState step(ShareJobState s, String job, long now) throws Exception { return s.next(ok(job), now); }

    @Test public void aNewJobIsFetchingFromNothing() {
        ShareJobState s = ShareJobState.start();
        assertEquals(ShareJobState.Kind.FETCHING, s.kind);
        assertEquals(0f, s.progress, 0);
    }

    @Test public void downloadingCarriesItsProgressAndTheVideosWords() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4,\"title\":\"A clip\","
                + "\"channel\":\"A channel\",\"thumbnail\":\"https://x.example/t.jpg\",\"durationSec\":95,\"stage\":\"fetch\",\"target\":\"phone\"}", 1);
        assertEquals(ShareJobState.Kind.FETCHING, s.kind);
        assertEquals(0.4f, s.progress, 0.0001f);
        assertEquals("A clip", s.title);
        assertEquals("A channel", s.channel);
        assertEquals("https://x.example/t.jpg", s.thumbnail);
        assertEquals(95, s.durationSec);
        assertEquals("fetch", s.stage);
        assertEquals("phone", s.target);
    }

    @Test public void progressOnlyMovesForward() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.6}", 1);
        s = step(s, "{\"state\":\"downloading\",\"progress\":0.3}", 2);
        assertEquals(0.6f, s.progress, 0.0001f);
        s = step(s, "{\"state\":\"downloading\"}", 3);
        assertEquals("a missing progress keeps it", 0.6f, s.progress, 0.0001f);
        s = step(s, "{\"state\":\"downloading\",\"progress\":0.8}", 4);
        assertEquals(0.8f, s.progress, 0.0001f);
    }

    @Test public void progressIsCappedBelowDoneUntilReady() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":1.0}", 1);
        assertEquals(0.99f, s.progress, 0.0001f);
        s = step(s, "{\"state\":\"downloading\",\"progress\":7}", 2);
        assertEquals(0.99f, s.progress, 0.0001f);
        s = step(s, "{\"state\":\"downloading\",\"progress\":-3}", 3);
        assertEquals(0.99f, s.progress, 0.0001f);
    }

    @Test public void readyAndStreamingAreTheHandOffStates() throws Exception {
        assertEquals(ShareJobState.Kind.READY, step(ShareJobState.start(), "{\"state\":\"ready\",\"progress\":1}", 1).kind);
        assertEquals(ShareJobState.Kind.STREAMING, step(ShareJobState.start(), "{\"state\":\"streaming\"}", 1).kind);
    }

    @Test public void aReadyJobDoesNotGoBackToFetching() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"ready\"}", 1);
        s = step(s, "{\"state\":\"downloading\",\"progress\":0.2}", 2);
        assertEquals(ShareJobState.Kind.READY, s.kind);
    }

    @Test public void aReadyJobCanStillFailOnAScreen() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"ready\",\"stage\":\"screen\"}", 1);
        s = step(s, "{\"state\":\"failed\",\"failure\":\"screen-unreachable\",\"failed\":\"server text\"}", 2);
        assertEquals(ShareJobState.Kind.FAILED, s.kind);
        assertEquals("screen-unreachable", s.failure);
    }

    @Test public void everyFailureCodeIsKeptAndAnythingElseIsOther() throws Exception {
        for (String code : new String[] { "unavailable", "fetch-failed", "screen-unreachable", "stale", "other" }) {
            assertEquals(code, step(ShareJobState.start(), "{\"state\":\"failed\",\"failure\":\"" + code + "\"}", 1).failure);
        }
        assertEquals("other", step(ShareJobState.start(), "{\"state\":\"failed\",\"failure\":\"made-up\"}", 1).failure);
        assertEquals("an older server names none", "other", step(ShareJobState.start(), "{\"state\":\"failed\",\"failed\":\"text\"}", 1).failure);
        assertEquals("other", step(ShareJobState.start(), "{\"state\":\"failed\",\"failure\":null}", 1).failure);
    }

    @Test public void anOlderServersStatusWorks() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"id\":\"s0123456789ab\",\"kind\":\"video\",\"state\":\"downloading\",\"progress\":0.5,\"title\":null}", 1);
        assertEquals(0.5f, s.progress, 0.0001f);
        assertEquals("", s.title);
        assertEquals("", s.channel);
        assertEquals("", s.stage);
        assertEquals(0, s.durationSec);
    }

    @Test public void anUnknownStateKeepsFetching() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.5}", 1);
        s = step(s, "{\"state\":\"queued-somewhere\"}", 2);
        assertEquals(ShareJobState.Kind.FETCHING, s.kind);
        assertEquals(0.5f, s.progress, 0.0001f);
    }

    @Test public void goneIsGoneAndStays() throws Exception {
        ShareJobState s = ShareJobState.start().next(result("gone"), 1);
        assertEquals(ShareJobState.Kind.GONE, s.kind);
        assertEquals("a gone job is final", ShareJobState.Kind.GONE, step(s, "{\"state\":\"ready\"}", 2).kind);
    }

    @Test public void aFailedJobIsFinal() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"failed\",\"failure\":\"unavailable\"}", 1);
        assertEquals(ShareJobState.Kind.FAILED, step(s, "{\"state\":\"downloading\"}", 2).kind);
    }

    @Test public void aTransportErrorKeepsWhatWasKnownAndCountsUp() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4,\"title\":\"A clip\"}", 1_000);
        s = s.next(null, 2_000);
        assertEquals(ShareJobState.Kind.UNREACHABLE, s.kind);
        assertTrue(s.retrying);
        assertEquals(1, s.errors);
        assertEquals(2_000, s.errorSince);
        assertEquals(0.4f, s.progress, 0.0001f);
        assertEquals("A clip", s.title);
        s = s.next(new JSONObject().put("ok", false), 4_000);
        assertEquals(2, s.errors);
        assertEquals("the streak began at the first error", 2_000, s.errorSince);
        s = s.next(result("error"), 8_000);
        assertEquals(3, s.errors);
    }

    @Test public void anAnswerEndsTheErrorStreakAndKeepsProgress() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4}", 1_000).next(null, 2_000);
        s = step(s, "{\"state\":\"downloading\",\"progress\":0.45}", 3_000);
        assertEquals(ShareJobState.Kind.FETCHING, s.kind);
        assertEquals(0, s.errors);
        assertEquals(0.45f, s.progress, 0.0001f);
    }

    @Test public void anOkAnswerWithNoJobIsAnError() throws Exception {
        assertEquals(ShareJobState.Kind.UNREACHABLE, ShareJobState.start().next(result("ok"), 1).kind);
    }

    @Test public void aStateAfterAnErrorOnAReadyJobStaysReady() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"ready\"}", 1).next(null, 2);
        assertEquals("a screen watch that loses the network still hands over", ShareJobState.Kind.READY, s.kind);
    }

    @Test public void progressIsAFractionNotAPercent() throws Exception {
        assertEquals(0.4f, step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4}", 1).progress, 0.0001f);
        // A server that sent 0..100 would read as 40 here: it must not pass for 4000 percent, nor reach "done" while fetching.
        ShareJobState percent = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":40}", 1);
        assertTrue(percent.progress <= ShareJobState.MAX_WHILE_FETCHING);
        assertTrue(percent.progress <= 1f);
    }

    @Test public void aReusedJobKeepsWhatItKnewButStartsTheClockAgain() throws Exception {
        ShareJobState s = step(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.6,\"title\":\"A clip\"}", 1);
        ShareJobState again = s.reused();
        assertEquals(ShareJobState.Kind.FETCHING, again.kind);
        assertEquals(0.6f, again.progress, 0.0001f);
        assertEquals("A clip", again.title);
        assertEquals(0, again.errors);
        assertEquals(-1, again.readyAt);
    }
}
