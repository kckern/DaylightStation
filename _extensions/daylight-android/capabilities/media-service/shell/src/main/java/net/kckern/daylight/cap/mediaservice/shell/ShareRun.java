package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/**
 * One shared video's run on Now playing, from the hand-off to the video playing here, being
 * watched on a screen, or failing in plain words. No Android: the activity feeds it each
 * answer of the status op (and the time) and does what the {@link Step} says. A retry moves
 * the run to a new job (and maybe another target) and starts it fresh. Pure.
 */
final class ShareRun {
    enum Act {
        NONE,
        /** The video is ready or streaming and the target is this phone: ask the player to play it. */
        PLAY_HERE,
        /** A screen has the video (or the watch ran out): the Starting frame can go. */
        SCREEN_PLAYING,
        /** Show the failure: {@link #failureWords} and {@link #actions}. */
        FAILED
    }

    static final class Step {
        final Act act;
        /** Ms to the next ask, or {@link SharePoll#STOP}. */
        final long delayMs;

        Step(Act act, long delayMs) {
            this.act = act;
            this.delayMs = delayMs;
        }
    }

    private final ShareStart start;
    private String jobId;
    private String target;
    private ShareJobState state = ShareJobState.start();
    private SharePoll poll;
    private boolean played, handedOver;
    /** A local failure code (home silent, too slow); "" otherwise. */
    private String localFailure = "";

    ShareRun(ShareStart start, long now) {
        this.start = start;
        this.jobId = start.jobId;
        this.target = start.target;
        this.poll = new SharePoll(!start.onThisPhone());
        this.poll.begin(now);
    }

    /** Whether a play request id names a shared video ("p:share:<job>"). */
    static boolean isShareRequest(String mediaId) { return mediaId != null && mediaId.startsWith("p:share:"); }

    String jobId() { return jobId; }
    String target() { return target; }
    boolean onThisPhone() { return NowPlayingActivity.LOCAL.equals(target); }
    String contentId() { return "share:" + jobId; }
    String mediaId() { return "p:" + contentId(); }
    ShareJobState state() { return state; }

    String title() {
        return start.titleKnown || state.title.isEmpty() ? start.title : state.title;
    }

    String art() { return !start.art.isEmpty() ? start.art : ShareStart.cover(state.thumbnail); }

    String channel() { return !start.channel.isEmpty() ? start.channel : state.channel; }

    boolean failed() { return !localFailure.isEmpty() || state.terminal(); }

    /** True while the activity should keep asking. */
    boolean polling() { return !failed() && !played && !handedOver; }

    String failureCode() { return !localFailure.isEmpty() ? localFailure : ShareWords.codeOf(state); }

    String failureWords(String screenName) { return ShareWords.failure(failureCode(), screenName); }

    ShareWords.Actions actions() { return ShareWords.actions(failureCode()); }

    /** The live line while the share is on its way. */
    String line(String screenName) { return ShareWords.line(state, onThisPhone(), screenName); }

    /** One answer of the status op, or null when none came. */
    Step onReply(JSONObject reply, long now) {
        if (failed()) return new Step(Act.NONE, SharePoll.STOP);
        state = state.next(reply, now);
        if (state.terminal()) return new Step(Act.FAILED, SharePoll.STOP);
        if (poll.unreachableTooLong(state, now)) { localFailure = ShareWords.UNREACHABLE; return new Step(Act.FAILED, SharePoll.STOP); }
        if (poll.tooSlow(state, now)) { localFailure = ShareWords.SLOW; return new Step(Act.FAILED, SharePoll.STOP); }
        long delay = poll.delay(state, now);
        if (state.handOff()) {
            if (onThisPhone()) {
                if (played) return new Step(Act.NONE, SharePoll.STOP);
                played = true;
                return new Step(Act.PLAY_HERE, SharePoll.STOP);
            }
            if (delay == SharePoll.STOP && !handedOver) {
                handedOver = true;
                return new Step(Act.SCREEN_PLAYING, SharePoll.STOP);
            }
        }
        return new Step(Act.NONE, delay);
    }

    /** "Check again" after home was silent or the fetch was slow: ask again with fresh budgets. */
    void checkAgain(long now) {
        localFailure = "";
        state = state.afterReturn();
        poll.begin(now);
    }

    /** The activity is back after a time away: a fresh error streak, the fetch budget as it was. */
    void returned() { state = state.afterReturn(); }

    /** A retry made a job (a new id, or the same one moved) for {@code newTarget} (the activity's id). */
    void retried(String newJobId, String newTarget, long now) {
        jobId = newJobId;
        target = "phone".equals(newTarget) ? NowPlayingActivity.LOCAL : newTarget;
        state = ShareJobState.start();
        poll = new SharePoll(!onThisPhone());
        poll.begin(now);
        played = false;
        handedOver = false;
        localFailure = "";
    }
}
