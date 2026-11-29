package net.kckern.daylight.cap.quickinput.shell;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

/**
 * The share sheet's send, apart from any view or thread: make the draft, ask the payload to
 * send it, and settle the draft by what came back; then what the person sees and what is
 * done about it ({@link #plan}), once, whether or not the sheet is still there
 * ({@link #complete}). No Android types: the draft store, the payload and the effects are
 * handed in.
 *
 * <p>One send of one share at a time ({@link #begin}): a second tap, or a sheet recreated while
 * the first send is out, cannot make a second draft (a new input id the server's ledger could
 * not de-dupe, so the video would play twice). The send finishes through {@link Effects} (the
 * destination remembered, Now playing opened, a toast) on the application's context, so a
 * sheet that is gone does not lose the hand-off; a sheet that is there is told by its watcher.
 */
final class ShareSender {
    private ShareSender() { }

    /** The queue's drafts. */
    interface Drafts {
        /** A new text draft for the destination, holding the text; its id. */
        String create(String destinationId, String label, String text) throws IOException;
        /** Hands the draft to the quick-input queue (sent when online); false when it could not be. */
        boolean queue(String draftId);
        /** The draft has done its job. */
        void discard(String draftId);
    }

    /** One call to the quick-input payload: request JSON in, answer JSON out. */
    interface Payload { String call(String request, long waitMs) throws Exception; }

    enum Outcome {
        /** The server took it (and perhaps named the job). */
        SENT,
        /** The payload said the household was not reachable: the draft is queued. */
        QUEUED,
        /** The call did not come back: the request may have gone. The same draft is queued; the ledger de-dupes it. */
        SAVED_CHECKING,
        /** The server refused it for good (too old, not a video). */
        REFUSED,
        /** It could not be done. */
        FAILED
    }

    static final class Result {
        final Outcome outcome;
        final String jobId, target, reason;
        /** The share's own content id when the server named it (ShareAnswers.Send.contentId); null otherwise. */
        String contentId;
        Result(Outcome outcome, String jobId, String target, String reason) {
            this.outcome = outcome;
            this.jobId = jobId;
            this.target = target;
            this.reason = reason;
        }

        Result withContent(String id) {
            contentId = id;
            return this;
        }
    }

    /** The payload's own budget for a send, plus the call's overhead. */
    static final long SEND_WAIT_MS = 20_000;

    /** Sends. Blocking: the caller runs it on a thread that is not interrupted. */
    static Result run(Drafts drafts, Payload payload, String owner, String destinationId, String label, String text) {
        String draft;
        try {
            draft = drafts.create(destinationId, label, text);
        } catch (IOException | RuntimeException failed) {
            return new Result(Outcome.FAILED, null, null, "other");
        }
        ShareAnswers.Send answer;
        boolean unclear = false;
        try {
            String request = new JSONObject().put("op", "share-send").put("owner", owner).put("destinationId", destinationId)
                    .put("text", text).put("inputId", draft).toString();
            answer = ShareAnswers.send(payload.call(request, SEND_WAIT_MS));
            unclear = answer.kind == ShareAnswers.Kind.UNKNOWN;
        } catch (Exception noAnswer) {
            // The request may or may not have reached the server: keep the draft, queued under the same id.
            answer = new ShareAnswers.Send(ShareAnswers.Kind.UNKNOWN, null, null, null);
            unclear = true;
        }
        if (answer.kind == ShareAnswers.Kind.QUEUED || unclear) {
            boolean queued;
            try { queued = drafts.queue(draft); } catch (RuntimeException failed) { queued = false; }
            if (!queued) return new Result(Outcome.FAILED, null, null, "other");
            return new Result(unclear ? Outcome.SAVED_CHECKING : Outcome.QUEUED, null, null, null);
        }
        try { drafts.discard(draft); } catch (RuntimeException keep) { /* the capture list shows it */ }
        if (answer.kind == ShareAnswers.Kind.SENT) return new Result(Outcome.SENT, answer.jobId, answer.target, null).withContent(answer.contentId);
        return new Result(answer.kind == ShareAnswers.Kind.REFUSED ? Outcome.REFUSED : Outcome.FAILED, null, null, answer.reason);
    }

    /**
     * Runs a send so that it always ends in a result: anything it throws (an Error too) is a
     * FAILED send, so the caller still completes it and the key is never left in flight, which
     * would block that text from being shared again.
     */
    static Result guarded(java.util.concurrent.Callable<Result> send) {
        try {
            Result r = send.call();
            return r != null ? r : new Result(Outcome.FAILED, null, null, "other");
        } catch (OutOfMemoryError outOfMemory) {
            throw outOfMemory;
        } catch (Throwable failed) {
            try { android.util.Log.w("ShareSender", "send failed: " + failed.getClass().getSimpleName()); } catch (RuntimeException noLog) { /* plain JVM */ }
            return new Result(Outcome.FAILED, null, null, "other");
        }
    }

    // ── what the outcome does ────────────────────────────────────────────────────

    static final String TOAST_QUEUED = "Saved · sending when online";
    static final String TOAST_CHECKING = "Saved · checking it went through";

    /** What to do with an outcome. */
    static final class Plan {
        /** Tell the payload where this went, so the next sheet starts there. */
        final boolean remember;
        /** Open Now playing on the job. */
        final boolean handoff;
        /** The sheet is done. */
        final boolean close;
        /** A line to say, or null. */
        final String toast;
        /** A reason the share did not go (the sheet stays and says it), or null. */
        final String failure;
        final String jobId, target;
        /** With the hand-off: the share's own content id, or null. */
        String contentId;

        Plan(boolean remember, boolean handoff, boolean close, String toast, String failure, String jobId, String target) {
            this.remember = remember;
            this.handoff = handoff;
            this.close = close;
            this.toast = toast;
            this.failure = failure;
            this.jobId = jobId;
            this.target = target;
        }
    }

    static Plan plan(Result r, boolean nowPlayingInstalled, String label) {
        switch (r.outcome) {
            case SENT: {
                if ("journal".equals(r.target)) return new Plan(true, false, true, ShareDecision.savedWords(label), null, null, null);
                boolean hand = r.jobId != null && nowPlayingInstalled;
                Plan p = new Plan(true, hand, true, hand ? null : "Sent to " + label, null, r.jobId, r.target);
                p.contentId = r.contentId;
                return p;
            }
            case QUEUED:
                return new Plan(true, false, true, TOAST_QUEUED, null, null, null);
            case SAVED_CHECKING:
                return new Plan(true, false, true, TOAST_CHECKING, null, null, null);
            default:
                return new Plan(false, false, false, null, r.reason == null ? "other" : r.reason, null, null);
        }
    }

    /** The things a finished send does outside the sheet, on the application's context. */
    interface Effects {
        void remember(String owner, String destinationId);
        void handoff(String jobId, String target);
        /** The hand-off with the share's own content id ({@code contentId} null when the server named none). */
        default void handoff(String jobId, String target, String contentId) { handoff(jobId, target); }
        void toast(String words);
    }

    // ── one send at a time ───────────────────────────────────────────────────────

    private static final Set<String> flying = new HashSet<>();
    private static final Map<String, List<Consumer<Plan>>> watchers = new HashMap<>();

    /** What a send is keyed by: this account's share of this text. */
    static String key(String owner, String text) { return owner + "\n" + text; }

    /** Starts a send; false when one for this very share is already out. */
    static synchronized boolean begin(String key) { return flying.add(key); }

    static synchronized boolean inFlight(String key) { return flying.contains(key); }

    /** A sheet that wants to be told how the send ended (and is to be removed again when it goes). */
    static synchronized void watch(String key, Consumer<Plan> watcher) {
        List<Consumer<Plan>> list = watchers.get(key);
        if (list == null) { list = new ArrayList<>(); watchers.put(key, list); }
        list.add(watcher);
    }

    static synchronized void unwatch(String key, Consumer<Plan> watcher) {
        List<Consumer<Plan>> list = watchers.get(key);
        if (list != null) list.remove(watcher);
    }

    /**
     * The send ended: do what its plan says through {@code fx}, once, then tell whoever is
     * watching. Null (and nothing done) when this send was already completed. Call on the main thread.
     */
    static Plan complete(String key, Result r, String owner, String destinationId, String label, boolean nowPlayingInstalled, Effects fx) {
        List<Consumer<Plan>> told;
        synchronized (ShareSender.class) {
            if (!flying.remove(key)) return null;
            told = watchers.remove(key);
        }
        Plan p = plan(r, nowPlayingInstalled, label);
        if (p.remember) fx.remember(owner, destinationId);
        if (p.handoff) fx.handoff(p.jobId, p.target, p.contentId);
        if (p.toast != null) fx.toast(p.toast);
        if (told != null) for (Consumer<Plan> w : told) w.accept(p);
        return p;
    }

    static synchronized void clearForTests() {
        flying.clear();
        watchers.clear();
    }
}
