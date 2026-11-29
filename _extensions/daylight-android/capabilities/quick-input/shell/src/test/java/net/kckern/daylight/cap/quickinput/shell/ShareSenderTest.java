package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.After;
import org.junit.Test;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

public class ShareSenderTest {
    @After public void forget() { ShareSender.clearForTests(); }

    private final List<String> events = new ArrayList<>();
    private boolean createFails, queueFails;
    private String answer = "{\"ok\":true,\"state\":\"sent\",\"share\":{\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\"}}";
    private Exception callFails;

    private final ShareSender.Drafts drafts = new ShareSender.Drafts() {
        @Override public String create(String destinationId, String label, String text) throws IOException {
            if (createFails) throw new IOException("disk");
            events.add("create " + destinationId);
            return "draft-1";
        }
        @Override public boolean queue(String draftId) { events.add("queue " + draftId); return !queueFails; }
        @Override public void discard(String draftId) { events.add("discard " + draftId); }
    };

    private final ShareSender.Payload payload = (request, waitMs) -> {
        events.add("call");
        if (callFails != null) throw callFails;
        return answer;
    };

    private ShareSender.Result run() {
        return ShareSender.run(drafts, payload, "owner", "share-screen-a", "Screen A", "https://youtu.be/abc");
    }

    @Test public void aSentShareDiscardsItsDraftAndNamesTheJob() {
        ShareSender.Result r = run();
        assertEquals(ShareSender.Outcome.SENT, r.outcome);
        assertEquals("s0123456789ab", r.jobId);
        assertEquals("screen-a", r.target);
        assertEquals(java.util.Arrays.asList("create share-screen-a", "call", "discard draft-1"), events);
    }

    @Test public void anExplicitQueuedAnswerQueuesTheDraft() {
        answer = "{\"ok\":true,\"state\":\"queued\"}";
        assertEquals(ShareSender.Outcome.QUEUED, run().outcome);
        assertEquals(java.util.Arrays.asList("create share-screen-a", "call", "queue draft-1"), events);
    }

    @Test public void aCallThatThrewAfterTheRequestMayHaveGoneIsSavedAndChecked() {
        callFails = new java.io.IOException("read timed out");
        assertEquals(ShareSender.Outcome.SAVED_CHECKING, run().outcome);
        assertTrue("the same draft id is queued, so the ledger can de-dupe", events.contains("queue draft-1"));
    }

    @Test public void anInterruptedWorkerIsTheSameAsAThrownCall() {
        callFails = new InterruptedException("stopped");
        assertEquals(ShareSender.Outcome.SAVED_CHECKING, run().outcome);
        assertTrue(events.contains("queue draft-1"));
    }

    @Test public void anUnreadableAnswerIsSavedAndChecked() {
        answer = "<html>proxy</html>";
        assertEquals(ShareSender.Outcome.SAVED_CHECKING, run().outcome);
    }

    @Test public void theTwoSavedStatesHaveDifferentWords() {
        String queued = ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.QUEUED, null, null, null), true, "Screen A").toast;
        String checking = ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.SAVED_CHECKING, null, null, null), true, "Screen A").toast;
        assertEquals("Saved · sending when online", queued);
        assertEquals("Saved · checking it went through", checking);
        assertNotEquals(queued, checking);
    }

    @Test public void aRefusedShareDiscardsItsDraftAndKeepsTheReason() {
        answer = "{\"ok\":false,\"state\":\"refused\",\"reason\":\"stale\"}";
        ShareSender.Result r = run();
        assertEquals(ShareSender.Outcome.REFUSED, r.outcome);
        assertEquals("stale", r.reason);
        assertTrue(events.contains("discard draft-1"));
    }

    @Test public void aFailedAnswerKeepsItsReason() {
        answer = "{\"ok\":false,\"state\":\"failed\",\"reason\":\"phone_unsupported\"}";
        ShareSender.Result r = run();
        assertEquals(ShareSender.Outcome.FAILED, r.outcome);
        assertEquals("phone_unsupported", r.reason);
    }

    @Test public void noDraftIsAFailureAndNothingIsSent() {
        createFails = true;
        ShareSender.Result r = run();
        assertEquals(ShareSender.Outcome.FAILED, r.outcome);
        assertEquals("other", r.reason);
        assertFalse(events.contains("call"));
    }

    @Test public void aDraftThatCannotBeQueuedIsAFailure() {
        answer = "{\"ok\":true,\"state\":\"queued\"}";
        queueFails = true;
        assertEquals(ShareSender.Outcome.FAILED, run().outcome);
        callFails = new IOException("x");
        events.clear();
        assertEquals(ShareSender.Outcome.FAILED, run().outcome);
    }

    // ── what each outcome does ───────────────────────────────────────────────────

    @Test public void aSentShareRemembersOpensNowPlayingAndCloses() {
        ShareSender.Plan p = ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.SENT, "s0123456789ab", "screen-a", null), true, "Screen A");
        assertTrue(p.remember);
        assertTrue(p.handoff);
        assertTrue(p.close);
        assertNull(p.toast);
    }

    @Test public void aSentShareWithNoNowPlayingOrNoJobSaysWhere() {
        assertEquals("Sent to Screen A", ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.SENT, "s0123456789ab", "screen-a", null), false, "Screen A").toast);
        ShareSender.Plan noJob = ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.SENT, null, null, null), true, "Screen A");
        assertFalse(noJob.handoff);
        assertEquals("Sent to Screen A", noJob.toast);
        assertTrue(noJob.close);
    }

    @Test public void aRefusedShareStaysOpenWithItsReasonAndRemembersNothing() {
        ShareSender.Plan p = ShareSender.plan(new ShareSender.Result(ShareSender.Outcome.REFUSED, null, null, "stale"), true, "Screen A");
        assertFalse(p.remember);
        assertFalse(p.close);
        assertEquals("stale", p.failure);
    }

    // ── one send at a time, finished exactly once ─────────────────────────────────

    private static final class Fx implements ShareSender.Effects {
        final List<String> log = new ArrayList<>();
        @Override public void remember(String owner, String destinationId) { log.add("remember " + destinationId); }
        @Override public void handoff(String jobId, String target) { log.add("handoff " + jobId + " " + target); }
        @Override public void handoff(String jobId, String target, String contentId) {
            log.add("handoff " + jobId + " " + target + (contentId == null ? "" : " " + contentId));
        }
        @Override public void toast(String words) { log.add("toast " + words); }
    }

    @Test public void theHandOffCarriesTheSharesOwnContentId() {
        String key = ShareSender.key("owner", "https://youtu.be/own");
        assertTrue(ShareSender.begin(key));
        Fx fx = new Fx();
        ShareSender.complete(key, sent().withContent("youtube:own"), "owner", "share-screen-a", "Screen A", true, fx);
        assertTrue(fx.log.toString(), fx.log.contains("handoff s0123456789ab screen-a youtube:own"));
    }

    private static ShareSender.Result sent() { return new ShareSender.Result(ShareSender.Outcome.SENT, "s0123456789ab", "screen-a", null); }

    @Test public void aSecondTapWhileASendIsOutIsIgnored() {
        String key = ShareSender.key("owner", "https://youtu.be/abc");
        assertTrue(ShareSender.begin(key));
        assertFalse(ShareSender.begin(key));
        assertTrue(ShareSender.inFlight(key));
        assertTrue("another share is its own send", ShareSender.begin(ShareSender.key("owner", "https://youtu.be/other")));
    }

    @Test public void theSheetGoingAwayMidSendStillOpensNowPlayingExactlyOnce() {
        String key = ShareSender.key("owner", "https://youtu.be/abc");
        ShareSender.begin(key);
        List<ShareSender.Plan> seen = new ArrayList<>();
        Consumer<ShareSender.Plan> ui = seen::add;
        ShareSender.watch(key, ui);
        ShareSender.unwatch(key, ui);           // destroyed during SENDING (rotation, back)
        Fx fx = new Fx();
        ShareSender.Plan p = ShareSender.complete(key, sent(), "owner", "share-screen-a", "Screen A", true, fx);
        assertNotNull(p);
        assertEquals(java.util.Arrays.asList("remember share-screen-a", "handoff s0123456789ab screen-a"), fx.log);
        assertTrue("nobody was watching", seen.isEmpty());
        assertNull("a second completion does nothing", ShareSender.complete(key, sent(), "owner", "share-screen-a", "Screen A", true, fx));
        assertEquals(2, fx.log.size());
        assertFalse(ShareSender.inFlight(key));
    }

    @Test public void aNewSheetWatchingTheSameSendIsToldWhenItEnds() {
        String key = ShareSender.key("owner", "https://youtu.be/abc");
        ShareSender.begin(key);
        List<ShareSender.Plan> first = new ArrayList<>(), second = new ArrayList<>();
        Consumer<ShareSender.Plan> a = first::add, b = second::add;
        ShareSender.watch(key, a);
        ShareSender.unwatch(key, a);
        ShareSender.watch(key, b);              // the recreated sheet
        Fx fx = new Fx();
        ShareSender.complete(key, sent(), "owner", "share-screen-a", "Screen A", true, fx);
        assertTrue(first.isEmpty());
        assertEquals(1, second.size());
        assertTrue(second.get(0).close);
        assertEquals(2, fx.log.size());
    }

    @Test public void aSavedShareCompletesWithAToastWhoeverIsWatching() {
        String key = ShareSender.key("owner", "x");
        ShareSender.begin(key);
        Fx fx = new Fx();
        ShareSender.complete(key, new ShareSender.Result(ShareSender.Outcome.SAVED_CHECKING, null, null, null), "owner", "share-screen-a", "Screen A", true, fx);
        assertEquals(java.util.Arrays.asList("remember share-screen-a", "toast Saved · checking it went through"), fx.log);
    }

    @Test public void aRefusalDoesNotRememberAndLetsTheSheetTryAgain() {
        String key = ShareSender.key("owner", "x");
        ShareSender.begin(key);
        Fx fx = new Fx();
        List<ShareSender.Plan> seen = new ArrayList<>();
        ShareSender.watch(key, seen::add);
        ShareSender.complete(key, new ShareSender.Result(ShareSender.Outcome.REFUSED, null, null, "stale"), "owner", "share-screen-a", "Screen A", true, fx);
        assertTrue(fx.log.isEmpty());
        assertEquals("stale", seen.get(0).failure);
        assertFalse(ShareSender.inFlight(key));
        assertTrue("the owner may send again", ShareSender.begin(key));
    }

    @Test public void aSendThatThrowsAnythingStillEndsAsAFailureSoTheKeyIsFreed() {
        ShareSender.clearForTests();
        assertTrue(ShareSender.begin("k"));
        ShareSender.Result r = ShareSender.guarded(() -> { throw new StackOverflowError("an Error, not an Exception"); });
        assertEquals(ShareSender.Outcome.FAILED, r.outcome);
        assertEquals("other", r.reason);
        ShareSender.complete("k", r, "owner", "dest", "Label", true, new Fx());
        assertFalse("the key is free again", ShareSender.inFlight("k"));
        assertTrue(ShareSender.begin("k"));
    }

    @Test public void aSendThatReturnsKeepsItsResult() {
        ShareSender.Result sent = new ShareSender.Result(ShareSender.Outcome.SENT, "s0123456789ab", "phone", null);
        assertSame(sent, ShareSender.guarded(() -> sent));
    }

    @Test(expected = OutOfMemoryError.class) public void anOutOfMemoryErrorIsNotSwallowed() {
        ShareSender.guarded(() -> { throw new OutOfMemoryError(); });
    }
}
