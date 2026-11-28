package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ShareWordsTest {
    private static ShareJobState of(String job) throws Exception {
        return ShareJobState.start().next(new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(job)), 1);
    }

    @Test public void failureWordsComeFromTheCode() {
        assertEquals("This video isn't available", ShareWords.failure("unavailable", ""));
        assertEquals("Couldn't get that video", ShareWords.failure("fetch-failed", ""));
        assertEquals("Office didn't start", ShareWords.failure("screen-unreachable", "Office"));
        assertEquals("The screen didn't start", ShareWords.failure("screen-unreachable", ""));
        assertEquals("That share was too old", ShareWords.failure("stale", ""));
        assertEquals("That didn't play", ShareWords.failure("other", ""));
        assertEquals("That didn't play", ShareWords.failure("anything else", ""));
        assertEquals("That didn't play", ShareWords.failure(null, ""));
        assertEquals("Can't reach home", ShareWords.failure(ShareWords.UNREACHABLE, ""));
        assertEquals("That's taking too long", ShareWords.failure(ShareWords.SLOW, ""));
    }

    @Test public void theLiveLineSaysWhatIsHappening() throws Exception {
        assertEquals("Fetching…", ShareWords.line(ShareJobState.start(), true, ""));
        assertEquals("Fetching 40%", ShareWords.line(of("{\"state\":\"downloading\",\"progress\":0.4}"), true, ""));
        assertEquals("Fetching 99%", ShareWords.line(of("{\"state\":\"downloading\",\"progress\":0.999}"), true, ""));
        assertEquals("Fetching 40%", ShareWords.line(of("{\"state\":\"downloading\",\"progress\":0.4}"), false, "Office"));
        assertEquals("Starting…", ShareWords.line(of("{\"state\":\"ready\"}"), true, ""));
        assertEquals("Starting on Office…", ShareWords.line(of("{\"state\":\"ready\"}"), false, "Office"));
        assertEquals("Streaming instead", ShareWords.line(of("{\"state\":\"streaming\"}"), true, ""));
    }

    @Test public void aLostConnectionSaysItIsRetrying() throws Exception {
        ShareJobState s = ShareJobState.start().next(null, 1);
        assertEquals("Can't reach home · trying again", ShareWords.line(s, true, ""));
    }

    @Test public void whatCanBeDoneAboutEachFailure() throws Exception {
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, ShareWords.actions("unavailable"));
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, ShareWords.actions("fetch-failed"));
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, ShareWords.actions("screen-unreachable"));
        assertEquals(ShareWords.Actions.RETRY_OR_MOVE, ShareWords.actions("other"));
        assertEquals("a share that is too old cannot be retried", ShareWords.Actions.NONE, ShareWords.actions("stale"));
        assertEquals(ShareWords.Actions.CHECK_AGAIN, ShareWords.actions(ShareWords.UNREACHABLE));
        assertEquals(ShareWords.Actions.CHECK_AGAIN, ShareWords.actions(ShareWords.SLOW));
        assertEquals("a gone job reads as too old", "stale", ShareWords.codeOf(ShareJobState.start().next(gone(), 1)));
    }

    private static JSONObject gone() throws Exception { return new JSONObject().put("ok", true).put("result", "gone"); }

    @Test public void theCodeOfAFailedState() throws Exception {
        assertEquals("fetch-failed", ShareWords.codeOf(of("{\"state\":\"failed\",\"failure\":\"fetch-failed\"}")));
    }

    @Test public void theRetryAnswersHaveWords() {
        assertEquals("Can't retry from here", ShareWords.retryProblem("unsupported"));
        assertEquals("That share was too old", ShareWords.retryProblem("gone"));
        assertEquals("Too many tries, wait a minute", ShareWords.retryProblem("busy"));
        assertEquals("That screen isn't set up for sharing", ShareWords.retryProblem("refused"));
        assertEquals("Couldn't try again", ShareWords.retryProblem("error"));
        assertEquals("Can't reach home", ShareWords.retryProblem("unreachable"));
    }
}
