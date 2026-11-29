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
    /** The share has landed (playing, or on the screen), was handed to the player or failed: nothing here plays it again. */
    private boolean settled;
    private boolean announcedReady, announcedFailure;
    /** A local failure code (home silent, too slow); "" otherwise. */
    private String localFailure = "";
    /** The share's own content id (the hand-off's, else the status's): what a screen plays for it; "" until known. */
    private String canonicalId;

    ShareRun(ShareStart start, long now) {
        this.start = start;
        this.jobId = start.jobId;
        this.target = start.target;
        this.canonicalId = start.canonicalId;
        this.poll = new SharePoll(!start.onThisPhone());
        this.poll.begin(now);
    }

    /** The run restored from a saved state. Only an unsettled run is ever saved, so this one starts fresh. */
    static ShareRun restore(ShareStart start, long now) { return new ShareRun(start, now); }

    /** The activity is stopping: true when the bar's "Starting…" for this share is to be taken away (it has not landed). */
    boolean onStop() { return !settled; }

    /** The video is in the player (the Starting frame went): done. */
    void onLanded() { settled = true; }

    /** A play request goes to the controller: when it is this share's, the run is done. */
    boolean onPlayIssued(String requestId) {
        if (!mediaId().equals(requestId)) return false;
        settled = true;
        return true;
    }

    /** A screen has the video, or the watch ran out: done. */
    void onScreenHandOver() { settled = true; }

    /** A play request still waiting for a controller when a new share begins is the old share's: dropped. Else as given. */
    static String supersede(String pendingPlayId) { return isShareRequest(pendingPlayId) ? null : pendingPlayId; }

    /** Whether a play request id names a shared video ("p:share:<job>"). */
    static boolean isShareRequest(String mediaId) { return mediaId != null && mediaId.startsWith("p:share:"); }

    String jobId() { return jobId; }

    boolean isPlaylist() { return jobId.startsWith("pl-"); }
    String target() { return target; }
    boolean onThisPhone() { return NowPlayingActivity.LOCAL.equals(target); }
    /** The share's legacy id: what this phone's own player plays it under (Ephemeral), and what an older screen shows. */
    String contentId() { return "share:" + jobId; }
    String mediaId() { return "p:" + contentId(); }

    /** The share's own content id ("youtube:abc", "youtube:list/PL…"), "" until the hand-off or the status names it. */
    String canonicalId() { return canonicalId; }

    /** What says a player holds this share: its job or playlist, and its own id once known (ShareMatch). */
    ShareMatch match() { return ShareMatch.of(jobId, canonicalId); }

    /**
     * Whether the player's current item ({@code heldId}, with the share its metadata names, or null) is this share: a
     * screen's video under its own id with this share's metadata, or the legacy id.
     */
    boolean holds(String heldId, ShareRef heldShare) { return match().holds(heldId, heldShare); }
    ShareJobState state() { return state; }

    String title() {
        return start.titleKnown || state.title.isEmpty() ? start.title : state.title;
    }

    String art() { return !start.art.isEmpty() ? start.art : ShareStart.cover(state.thumbnail); }

    /** The Starting frame's bar: the job's progress (ScreenShareLanding.fraction). */
    float fraction() { return ScreenShareLanding.fraction(state); }

    /** ms the job has read ready at {@code now}, or -1. */
    long readyFor(long now) { return state.readyAt < 0 ? -1 : Math.max(0, now - state.readyAt); }

    String channel() { return !start.channel.isEmpty() ? start.channel : state.channel; }

    boolean failed() { return !localFailure.isEmpty() || state.terminal(); }

    /** The video landed, was handed to the player, or a screen has it: it will not be played again, saved or asked about. */
    void settle() { settled = true; }

    boolean settled() { return settled; }

    /** Worth saving across a recreation: still going, not landed, not failed. */
    boolean savable() { return !settled && !failed(); }

    /** The title to save: only one the preview gave (the default stands for "not known yet"). */
    String savedTitle() { return start.titleKnown ? start.title : ""; }

    /** True while the activity should keep asking. */
    boolean polling() { return !settled && !failed() && !played && !handedOver; }

    /**
     * Back after a time away with a play that was asked for but never made (the controller was
     * not there when the person left): ask again. A settled, failed or screen run is untouched.
     */
    void replayHere() {
        if (settled || failed() || !onThisPhone()) return;
        played = false;
    }

    /** What a screen reader is told, once on ready and once on failure; "" otherwise (progress is never announced). */
    String takeAnnouncement(String screenName) {
        if (failed()) {
            if (announcedFailure) return "";
            announcedFailure = true;
            return failureWords(screenName);
        }
        if (state.handOff() && !announcedReady) {
            announcedReady = true;
            return onThisPhone() ? "Ready. Starting the video."
                    : "Ready. Starting on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName) + ".";
        }
        return "";
    }

    String failureCode() { return !localFailure.isEmpty() ? localFailure : ShareWords.codeOf(state); }

    String failureWords(String screenName) { return ShareWords.failure(failureCode(), screenName); }

    ShareWords.Actions actions() { return ShareWords.actions(failureCode()); }

    /** The live line while the share is on its way. */
    String line(String screenName) { return ShareWords.line(state, onThisPhone(), screenName); }

    /** A playlist's second line ("1 of 24 \u00b7 Piano lessons"), or "". */
    String playlistLine() { return ShareWords.playlistLine(state); }

    /**
     * The Starting frame's live words: the line, then the playlist's place after it ("Starting on Office… · 1 of 3").
     * One line: the status shows one, and a second line read as a doubled "……" (its cut-off mark after the first).
     */
    String liveWords(String screenName) {
        String place = ShareWords.playlistPlace(state);
        return place.isEmpty() ? line(screenName) : line(screenName) + " \u00b7 " + place;
    }

    /** One answer of the status op, or null when none came. */
    Step onReply(JSONObject reply, long now) { return onReply(reply, now, ""); }

    /** As above; {@code heldId} is the content id the target's player holds now ("" for none or unknown). */
    Step onReply(JSONObject reply, long now, String heldId) {
        if (settled || failed()) return new Step(Act.NONE, SharePoll.STOP);
        // Rate limited: pause the poll for Retry-After; not an error answer, and the slow-fetch budget does not count the pause.
        if (reply != null && "limited".equals(reply.optString("result", ""))) {
            return new Step(Act.NONE, Math.max(1000, reply.optLong("retryAfterMs", 60_000)));
        }
        state = state.next(reply, now);
        learnCanonical(reply);
        if (state.terminal()) return new Step(Act.FAILED, SharePoll.STOP);
        if (poll.unreachableTooLong(state, now)) { localFailure = ShareWords.UNREACHABLE; return new Step(Act.FAILED, SharePoll.STOP); }
        if (poll.tooSlow(state, now)) { localFailure = ShareWords.SLOW; return new Step(Act.FAILED, SharePoll.STOP); }
        long delay = poll.delay(state, now);
        if (state.handOff()) {
            if (onThisPhone()) {
                if (played) return new Step(Act.NONE, SharePoll.STOP);
                // The video is already in the player (a recreated screen, a second answer): never reload it from 0.
                if (contentId().equals(heldId)) { played = true; settled = true; return new Step(Act.NONE, SharePoll.STOP); }
                played = true;
                return new Step(Act.PLAY_HERE, SharePoll.STOP);
            }
            // A screen: only the end of the watch hands over here (the remote's own item landing does it too, through settle()).
            if (delay == SharePoll.STOP && !handedOver) {
                handedOver = true;
                return new Step(Act.SCREEN_PLAYING, SharePoll.STOP);
            }
        }
        return new Step(Act.NONE, delay);
    }

    /**
     * The status names the share's own id: a video's job its {@code canonicalContentId}, a playlist its
     * {@code playlistContentId} (its items' own ids change as the screen moves on). The hand-off's id stands when given.
     */
    private void learnCanonical(JSONObject reply) {
        JSONObject job = reply == null || !"ok".equals(reply.optString("result", "")) ? null : reply.optJSONObject("job");
        if (job == null || !canonicalId.isEmpty()) return;
        String id = net.kckern.daylight.shellkit.ShareHandoff.contentId(isPlaylist()
                ? job.optString("playlistContentId", "") : job.optString("canonicalContentId", ""));
        if (!id.isEmpty()) canonicalId = id;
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
    void retried(String newJobId, String newTarget, long now) { retried(newJobId, newTarget, now, false); }

    /** {@code reused}: the backend kept the live job (same id), so its progress carries on instead of going back to 0. */
    void retried(String newJobId, String newTarget, long now, boolean reused) {
        ShareJobState before = state;
        jobId = newJobId;
        target = "phone".equals(newTarget) ? NowPlayingActivity.LOCAL : newTarget;
        state = reused && !before.terminal() ? before.reused() : ShareJobState.start();
        settled = false;
        announcedReady = false;
        announcedFailure = false;
        poll = new SharePoll(!onThisPhone());
        poll.begin(now);
        played = false;
        handedOver = false;
        localFailure = "";
    }
}
