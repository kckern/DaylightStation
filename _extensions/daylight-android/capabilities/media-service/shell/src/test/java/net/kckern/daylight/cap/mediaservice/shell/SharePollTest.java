package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class SharePollTest {
    private static ShareJobState fetching(long now) throws Exception {
        return ShareJobState.start().next(new JSONObject().put("ok", true).put("result", "ok")
                .put("job", new JSONObject().put("state", "downloading").put("progress", 0.1)), now);
    }

    private static ShareJobState stateOf(String json, long now) throws Exception {
        return ShareJobState.start().next(new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(json)), now);
    }

    @Test public void fetchingIsPolledEveryTwoSeconds() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        assertEquals(2_000, p.delay(fetching(1_000), 1_000));
        assertEquals(2_000, p.delay(fetching(60_000), 60_000));
    }

    @Test public void errorsBackOffFromTwoToEightSeconds() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        ShareJobState s = fetching(0);
        long[] want = { 2_000, 4_000, 8_000, 8_000, 8_000 };
        long now = 1_000;
        for (long w : want) {
            s = s.next(null, now);
            assertEquals(w, p.delay(s, now));
            now += w;
        }
    }

    @Test public void homeBeingGoneForAMinuteGivesUp() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        ShareJobState s = fetching(0).next(null, 10_000);
        assertFalse(p.unreachableTooLong(s, 69_000));
        assertTrue(p.unreachableTooLong(s, 70_000));
        assertEquals("no more polls once it gave up", SharePoll.STOP, p.delay(s, 70_000));
    }

    @Test public void aFetchThatNeverFinishesGivesUpAfterTenMinutes() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(1_000);
        assertFalse(p.tooSlow(fetching(0), 600_000));
        assertTrue(p.tooSlow(fetching(0), 601_000));
        assertEquals(SharePoll.STOP, p.delay(fetching(0), 601_000));
    }

    @Test public void thePhoneStopsPollingWhenItIsReadyOrStreaming() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        assertEquals(SharePoll.STOP, p.delay(stateOf("{\"state\":\"ready\"}", 1), 1));
        assertEquals(SharePoll.STOP, p.delay(stateOf("{\"state\":\"streaming\"}", 1), 1));
    }

    @Test public void aFailedOrGoneJobStopsThePoll() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        assertEquals(SharePoll.STOP, p.delay(stateOf("{\"state\":\"failed\"}", 1), 1));
        assertEquals(SharePoll.STOP, p.delay(ShareJobState.start().next(new JSONObject().put("ok", true).put("result", "gone"), 1), 1));
    }

    @Test public void aScreenKeepsWatchingAfterReadyForTheWholeBudgetWhateverTheStage() throws Exception {
        // The backend's status says stage "play" for every ready or streaming job: the stage never ends the watch.
        SharePoll p = new SharePoll(true);
        p.begin(0);
        ShareJobState ready = stateOf("{\"state\":\"ready\",\"stage\":\"play\"}", 10_000);
        assertEquals(3_000, p.delay(ready, 10_000));
        assertEquals(3_000, p.delay(ready, 50_000));
        assertEquals("the watch budget is forty-five seconds from the first ready", SharePoll.STOP, p.delay(ready, 55_000));
        SharePoll q = new SharePoll(true);
        q.begin(0);
        assertEquals("stage play on the first ready answer is not the end", 3_000, q.delay(stateOf("{\"state\":\"streaming\",\"stage\":\"play\"}", 1), 1));
    }

    @Test public void thisPhoneStopsAskingAtOnceWhenReady() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        assertEquals(SharePoll.STOP, p.delay(stateOf("{\"state\":\"ready\",\"stage\":\"play\"}", 1), 1));
    }

    @Test public void comingBackStartsTheErrorStreakAgainButNotTheFetchBudget() throws Exception {
        SharePoll p = new SharePoll(false);
        p.begin(0);
        ShareJobState s = fetching(0).next(null, 10_000);
        ShareJobState back = s.afterReturn();
        assertEquals(0, back.errors);
        assertEquals(ShareJobState.Kind.FETCHING, back.kind);
        assertFalse(p.unreachableTooLong(back, 500_000));
        assertTrue("the fetch budget still counts the time away", p.tooSlow(back, 700_000));
    }
}
