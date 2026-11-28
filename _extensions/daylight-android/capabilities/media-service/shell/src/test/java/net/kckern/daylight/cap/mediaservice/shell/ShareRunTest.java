package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ShareRunTest {
    private static ShareStart phone() { return ShareStart.of("s0123456789ab", "phone", "A clip", "", "Chan", 95); }
    private static ShareStart screen() { return ShareStart.of("s0123456789ab", "screen-a", "A clip", "", "Chan", 95); }

    private static JSONObject ok(String job) throws Exception {
        return new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(job));
    }

    @Test public void aFetchOnThisPhoneShowsProgressThenPlaysHere() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.4}"), 2_000);
        assertEquals(ShareRun.Act.NONE, s.act);
        assertEquals(2_000, s.delayMs);
        assertEquals("Fetching 40%", run.line("This phone"));
        s = run.onReply(ok("{\"state\":\"ready\",\"progress\":1}"), 6_000);
        assertEquals(ShareRun.Act.PLAY_HERE, s.act);
        assertEquals(SharePoll.STOP, s.delayMs);
        assertEquals("Starting…", run.line("This phone"));
    }

    @Test public void playingIsAskedForOnce() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        assertEquals(ShareRun.Act.PLAY_HERE, run.onReply(ok("{\"state\":\"streaming\"}"), 1_000).act);
        assertEquals(ShareRun.Act.NONE, run.onReply(ok("{\"state\":\"streaming\"}"), 2_000).act);
        assertEquals("Streaming instead", run.line("This phone"));
    }

    @Test public void aScreenIsWatchedAfterReadyEvenThoughTheBackendSaysStagePlay() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"ready\",\"stage\":\"play\"}"), 5_000);
        assertEquals(ShareRun.Act.NONE, s.act);
        assertEquals(3_000, s.delayMs);
        assertEquals("Starting on Office…", run.line("Office"));
        s = run.onReply(ok("{\"state\":\"streaming\",\"stage\":\"play\"}"), 9_000);
        assertEquals("still no hand-over: only the remote's own item or the end of the watch hands over", ShareRun.Act.NONE, s.act);
        assertEquals(3_000, s.delayMs);
    }

    @Test public void aReadyJobThatTurnsFailedInsideTheWatchIsShownWithItsWords() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"streaming\",\"stage\":\"play\"}"), 2_000);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"failed\",\"failure\":\"screen-unreachable\",\"stage\":\"screen\"}"), 11_000);
        assertEquals(ShareRun.Act.FAILED, s.act);
        assertEquals("screen-unreachable", run.failureCode());
        assertEquals("Office didn't start", run.failureWords("Office"));
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, run.actions());
    }

    @Test public void aScreenWatchThatRunsOutHandsOverToTheRemote() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"ready\"}"), 5_000);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"ready\"}"), 50_000);
        assertEquals(ShareRun.Act.SCREEN_PLAYING, s.act);
        assertEquals(SharePoll.STOP, s.delayMs);
    }

    @Test public void aFailureOnAScreenIsShownWithItsWords() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"ready\"}"), 5_000);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"failed\",\"failure\":\"screen-unreachable\"}"), 8_000);
        assertEquals(ShareRun.Act.FAILED, s.act);
        assertEquals("Office didn't start", run.failureWords("Office"));
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, run.actions());
        assertTrue(run.failed());
    }

    @Test public void aGoneJobFailsAsNoLongerThereWithNoActions() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        ShareRun.Step s = run.onReply(new JSONObject().put("ok", true).put("result", "gone"), 1_000);
        assertEquals(ShareRun.Act.FAILED, s.act);
        assertEquals("That share is no longer there", run.failureWords(""));
        assertEquals(ShareWords.Actions.NONE, run.actions());
    }

    @Test public void homeGoneForAMinuteFailsPlainlyWithACheckAgain() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        ShareRun.Step s = run.onReply(null, 10_000);
        assertEquals(ShareRun.Act.NONE, s.act);
        assertEquals(2_000, s.delayMs);
        assertEquals("Can't reach home · trying again", run.line(""));
        s = run.onReply(null, 71_000);
        assertEquals(ShareRun.Act.FAILED, s.act);
        assertEquals("Can't reach home", run.failureWords(""));
        assertEquals(ShareWords.Actions.CHECK_AGAIN, run.actions());
    }

    @Test public void aFetchThatNeverEndsFailsAsSlow() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        assertEquals(ShareRun.Act.NONE, run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.2}"), 599_000).act);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.2}"), 601_000);
        assertEquals(ShareRun.Act.FAILED, s.act);
        assertEquals("That's taking too long", run.failureWords(""));
        assertEquals(ShareWords.Actions.CHECK_AGAIN, run.actions());
    }

    @Test public void checkingAgainPollsAgainWithoutARetryCall() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(null, 10_000);
        run.onReply(null, 71_000);
        assertTrue(run.failed());
        run.checkAgain(80_000);
        assertFalse(run.failed());
        assertEquals("Fetching…", run.line(""));
        ShareRun.Step s = run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.5}"), 82_000);
        assertEquals(2_000, s.delayMs);
    }

    @Test public void aRetryMovesToTheNewJobAndTargetAndStartsFresh() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"failed\",\"failure\":\"fetch-failed\"}"), 1_000);
        run.retried("s111111111111", "phone", 5_000);
        assertEquals("s111111111111", run.jobId());
        assertTrue(run.onThisPhone());
        assertFalse(run.failed());
        assertEquals("A clip", run.title());
        assertEquals("a new job starts from nothing", "Fetching…", run.line(""));
        assertEquals(ShareRun.Act.PLAY_HERE, run.onReply(ok("{\"state\":\"ready\"}"), 8_000).act);
    }

    @Test public void theVideosWordsFromTheStatusFillWhatTheHandOffLacked() throws Exception {
        ShareRun run = new ShareRun(ShareStart.of("s0123456789ab", "phone", null, null, null, 0), 0);
        run.onReply(ok("{\"state\":\"downloading\",\"title\":\"Real title\",\"channel\":\"Chan\",\"thumbnail\":\"https://x.example/t.jpg\"}"), 1_000);
        assertEquals("Real title", run.title());
        assertEquals("https://x.example/t.jpg", run.art());
        assertEquals("Chan", run.channel());
    }

    @Test public void theHandOffsOwnWordsWinOverALaterStatus() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(ok("{\"state\":\"downloading\",\"title\":\"Another\"}"), 1_000);
        assertEquals("A clip", run.title());
    }

    @Test public void comingBackResumesWithAFreshErrorStreak() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(null, 10_000);
        run.returned();
        assertEquals("Fetching…", run.line(""));
    }

    @Test public void aFinishedRunDoesNotPoll() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(ok("{\"state\":\"ready\"}"), 1_000);
        assertFalse("handed to playback", run.polling());
        ShareRun other = new ShareRun(phone(), 0);
        assertTrue(other.polling());
    }

    // ── settled runs, replays, a second share ───────────────────────────────────

    @Test public void aSettledRunNeverPlaysAgainAndStopsPolling() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.settle();
        assertTrue(run.settled());
        assertFalse(run.polling());
        ShareRun.Step s = run.onReply(ok("{\"state\":\"ready\"}"), 1_000);
        assertEquals(ShareRun.Act.NONE, s.act);
        assertEquals(SharePoll.STOP, s.delayMs);
        run.replayHere();
        assertEquals("a settled run is never re-armed", ShareRun.Act.NONE, run.onReply(ok("{\"state\":\"ready\"}"), 2_000).act);
    }

    @Test public void aRestoredRunStartsFreshAndPolling() {
        ShareRun run = ShareRun.restore(phone(), 0);
        assertTrue(run.polling());
        assertFalse(run.settled());
        assertTrue("only an unsettled run is ever saved, so a restored one is never settled", run.savable());
    }

    @Test public void leavingTakesTheBarsLineAwayUntilTheShareHasLanded() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        assertTrue(run.onStop());
        run.onLanded();
        assertTrue(run.settled());
        assertFalse("landed: nothing to abandon, nothing to replay", run.onStop());
    }

    @Test public void handingThePlayToTheControllerSettlesTheRun() {
        ShareRun run = new ShareRun(phone(), 0);
        assertFalse("some other request", run.onPlayIssued("p:plex:1"));
        assertFalse(run.settled());
        assertTrue(run.onPlayIssued("p:share:s0123456789ab"));
        assertTrue(run.settled());
        assertFalse(run.savable());
    }

    @Test public void aScreenHandOverSettlesTheRun() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"ready\"}"), 5_000);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"ready\"}"), 50_000);
        assertEquals(ShareRun.Act.SCREEN_PLAYING, s.act);
        run.onScreenHandOver();
        assertTrue(run.settled());
    }

    @Test public void aScreenIsToldWhereItStarts() throws Exception {
        ShareRun run = new ShareRun(screen(), 0);
        run.onReply(ok("{\"state\":\"ready\"}"), 3_000);
        assertEquals("Ready. Starting on Office.", run.takeAnnouncement("Office"));
        ShareRun nameless = new ShareRun(screen(), 0);
        nameless.onReply(ok("{\"state\":\"ready\"}"), 3_000);
        assertEquals("Ready. Starting on the screen.", nameless.takeAnnouncement(""));
    }

    @Test public void aRunIsOnlySavedWhileItIsStillGoing() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        assertTrue(run.savable());
        run.settle();
        assertFalse("landed, handed over or screen playing", run.savable());
        ShareRun failed = new ShareRun(phone(), 0);
        failed.onReply(ok("{\"state\":\"failed\",\"failure\":\"fetch-failed\"}"), 1_000);
        assertFalse(failed.savable());
    }

    @Test public void theVideoAlreadyHeldIsNotPlayedAgain() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        ShareRun.Step s = run.onReply(ok("{\"state\":\"ready\"}"), 1_000, "share:s0123456789ab");
        assertEquals(ShareRun.Act.NONE, s.act);
        assertEquals(SharePoll.STOP, s.delayMs);
        assertTrue(run.settled());
        ShareRun other = new ShareRun(phone(), 0);
        assertEquals(ShareRun.Act.PLAY_HERE, other.onReply(ok("{\"state\":\"ready\"}"), 1_000, "plex:1").act);
        assertFalse(other.settled());
    }

    @Test public void aPlayAskedButNeverPlayedIsAskedAgainWhenTheScreenIsBack() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        assertEquals(ShareRun.Act.PLAY_HERE, run.onReply(ok("{\"state\":\"ready\"}"), 1_000).act);
        assertFalse(run.polling());
        run.replayHere();
        assertTrue(run.polling());
        assertEquals(ShareRun.Act.PLAY_HERE, run.onReply(ok("{\"state\":\"ready\"}"), 5_000).act);
    }

    @Test public void replayHereDoesNothingOnAScreenOrAFailedRun() throws Exception {
        ShareRun screenRun = new ShareRun(screen(), 0);
        screenRun.replayHere();
        assertTrue(screenRun.polling());
        ShareRun failed = new ShareRun(phone(), 0);
        failed.onReply(ok("{\"state\":\"failed\"}"), 1_000);
        failed.replayHere();
        assertTrue(failed.failed());
        assertFalse(failed.polling());
    }

    @Test public void aNewShareDropsAnUnstartedPlayOfTheOldOne() {
        assertNull(ShareRun.supersede("p:share:s0123456789ab"));
        assertEquals("a tapped item is not a share's", "plex:1", ShareRun.supersede("plex:1"));
        assertNull(ShareRun.supersede(null));
    }

    // ── minor fixes ──────────────────────────────────────────────────────────────

    @Test public void theDefaultTitleIsNotSavedAsKnown() throws Exception {
        ShareRun unknown = new ShareRun(ShareStart.of("s0123456789ab", "phone", null, null, null, 0), 0);
        assertEquals("", unknown.savedTitle());
        assertEquals("A clip", new ShareRun(phone(), 0).savedTitle());
    }

    @Test public void aReusedLiveJobKeepsItsProgress() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.6}"), 2_000);
        run.retried("s0123456789ab", "phone", 4_000, true);
        assertEquals("Fetching 60%", run.line(""));
        run.retried("s111111111111", "phone", 6_000, false);
        assertEquals("a new job starts from nothing", "Fetching…", run.line(""));
    }

    @Test public void readyIsAnnouncedOnceAndAFailureOnce() throws Exception {
        ShareRun run = new ShareRun(phone(), 0);
        run.onReply(ok("{\"state\":\"downloading\",\"progress\":0.2}"), 1_000);
        assertEquals("progress is never announced", "", run.takeAnnouncement("This phone"));
        run.onReply(ok("{\"state\":\"ready\"}"), 3_000);
        assertEquals("Ready. Starting the video.", run.takeAnnouncement("This phone"));
        assertEquals("", run.takeAnnouncement("This phone"));
        ShareRun failing = new ShareRun(phone(), 0);
        failing.onReply(ok("{\"state\":\"failed\",\"failure\":\"unavailable\"}"), 1_000);
        assertEquals(failing.failureWords(""), failing.takeAnnouncement(""));
        assertEquals("", failing.takeAnnouncement(""));
    }
}
