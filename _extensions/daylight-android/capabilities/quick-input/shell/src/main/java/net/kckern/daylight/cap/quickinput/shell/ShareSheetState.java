package net.kckern.daylight.cap.quickinput.shell;

import java.util.ArrayList;
import java.util.List;
import java.util.function.LongSupplier;

/**
 * What the share sheet is showing and doing, apart from any view: the preview (a skeleton
 * until it lands, never empty), the destination list, the chosen destination and the send.
 * Pure: every change is a method that says whether it changed anything, and time comes from
 * an injected clock, so each combination is a plain test. Single-threaded: the sheet calls it
 * on the main thread.
 *
 * <pre>
 *   preview:       LOADING ──arrived──► READY            (text, channel or length known)
 *                     │  └──arrived──► NONE              (none of them: the text's first line is used)
 *                     └──failed / timed out──► NONE      (a late preview still replaces NONE, until Send)
 *   destinations:  LOADING ──► READY (live) | OFFLINE_CACHE (cache or the device file's line)
 *   send:          IDLE ──► SENDING ──► SENT | QUEUED_OFFLINE | FAILED(reason)
 *                                        FAILED ──► SENDING again (the owner may pick another)
 * </pre>
 *
 * Once Send is tapped the sheet is settled: a preview or a new list that arrives after it is
 * ignored, so what was shown when the owner decided is what was sent.
 */
final class ShareSheetState {
    enum Preview { LOADING, READY, NONE }
    enum Destinations { LOADING, READY, OFFLINE_CACHE }
    enum Send { IDLE, SENDING, QUEUED_OFFLINE, SENT, FAILED }

    private final LongSupplier clock;
    private final long previewTimeoutMs;
    private final long previewStartedAt;

    private Preview preview = Preview.LOADING;
    private String title, channel, thumbnail, provider;
    private int durationSec = -1;

    private Destinations destinations = Destinations.LOADING;
    private List<ShareActivity.Target> targets = new ArrayList<>();
    private String chosenId;
    private boolean chosenByOwner;

    private Send send = Send.IDLE;
    private String jobId, jobTarget, failure;

    ShareSheetState(LongSupplier clock, long previewTimeoutMs) {
        this.clock = clock;
        this.previewTimeoutMs = previewTimeoutMs;
        this.previewStartedAt = clock.getAsLong();
    }

    // ── preview ───────────────────────────────────────────────────────────────

    /** The preview came. Ignored once Send was tapped, and once a preview was already taken. */
    boolean previewArrived(String title, String channel, String thumbnail, int durationSec) {
        return previewArrived(title, channel, thumbnail, durationSec, null);
    }

    boolean previewArrived(String title, String channel, String thumbnail, int durationSec, String provider) {
        if (send != Send.IDLE || preview == Preview.READY) return false;
        boolean any = !blank(title) || !blank(channel) || durationSec > 0;
        if (!any) {
            if (preview == Preview.NONE) return false;
            preview = Preview.NONE;
            return true;
        }
        this.title = blank(title) ? null : title.trim();
        this.channel = blank(channel) ? null : channel.trim();
        this.provider = blank(provider) ? null : provider.trim();
        this.thumbnail = blank(thumbnail) ? null : thumbnail.trim();
        this.durationSec = durationSec > 0 ? durationSec : -1;
        preview = Preview.READY;
        return true;
    }

    // A YouTube playlist (or a video inside one) and the owner's scope choice: the whole playlist unless switched.
    private boolean playlistLink;
    private int playlistCount = -1;
    private boolean playlistCapped;
    private String playlistNote, playlistTitle;
    private PlaylistCard.Scope scope = PlaylistCard.defaultScope();

    /** The preview says this is a playlist (kind playlist) or a video inside one. */
    void previewPlaylist(boolean isPlaylistLink, String title, int count, boolean capped, String note) {
        if (send != Send.IDLE) return;
        this.playlistLink = isPlaylistLink;
        this.playlistTitle = title;
        this.playlistCount = count;
        this.playlistCapped = capped;
        this.playlistNote = note;
    }

    private String playlistFailure = "";

    /** The backend could not give a playlist for this phone (playlist-unsupported, playlist-unavailable): its words, or a plain default. */
    void previewPlaylistFailed(String message) {
        if (send != Send.IDLE) return;
        playlistFailure = message == null || message.trim().isEmpty() ? "This playlist can\u2019t be played here" : message.trim();
    }

    boolean hasPlaylist() { return playlistCount > 0; }
    boolean isPlaylistLink() { return playlistLink; }
    PlaylistCard.Scope scope() { return scope; }

    boolean chooseScope(PlaylistCard.Scope next) {
        if (send != Send.IDLE && send != Send.FAILED) return false;
        if (next == scope) return false;
        scope = next;
        return true;
    }

    /** The card's playlist line: "Playlist · 24 videos" for a playlist, "From <playlist> · 24 videos" for a video in one; "" when none. */
    String playlistLine() {
        if (!playlistFailure.isEmpty()) return playlistFailure;
        if (!hasPlaylist()) return "";
        return playlistLink ? PlaylistCard.playlistLine(playlistCount, playlistCapped, playlistNote)
                : PlaylistCard.fromLine(playlistTitle, playlistCount);
    }

    /** What is sent: the text as shared, or, for "Just this video", with its playlist parts stripped. */
    String bodyToSend(String text) {
        return hasPlaylist() && !playlistLink && scope == PlaylistCard.Scope.JUST_THIS ? PlaylistLink.strip(text) : text;
    }

    private Boolean castable;
    private String journalId = "journal", journalLabel = "Journal";

    /** What the preview says about where this can go; before it lands (or when it failed) nothing is set. */
    void previewRoute(boolean castable, String destinationId, String destinationLabel) {
        if (send != Send.IDLE) return;
        this.castable = castable;
        // A non-castable share with no destination named has nowhere to be saved.
        journalConfigured = castable || !blank(destinationId);
        if (!blank(destinationId)) journalId = destinationId.trim();
        if (!blank(destinationLabel)) journalLabel = destinationLabel.trim();
    }

    /** Screens, the Journal, or undecided while the preview loads (ShareDecision). */
    ShareDecision.Route route(String text) {
        lastRoute = ShareDecision.of(castable, preview == Preview.LOADING, text);
        return lastRoute;
    }

    private boolean journalConfigured = true;

    /** False when the backend named no destination for a non-castable share: say so, offer no Save. */
    boolean journalConfigured() { return journalConfigured; }

    private ShareDecision.Route lastRoute = ShareDecision.Route.UNDECIDED;

    /** Where a non-castable share is saved. */
    ShareActivity.Target journal() {
        // The queue and the payload know it as a share target: "share-journal" is /api/v1/share/to/journal/text.
        return new ShareActivity.Target("share-" + journalId, journalLabel);
    }

    String journalLabel() { return journalLabel; }

    /** There is no preview (the server has none, or the call failed). */
    boolean previewFailed() {
        if (send != Send.IDLE || preview != Preview.LOADING) return false;
        preview = Preview.NONE;
        return true;
    }

    /** Time passing: a preview that has not come within its budget is none. True when it changed. */
    boolean tick() {
        if (preview != Preview.LOADING || clock.getAsLong() - previewStartedAt < previewTimeoutMs) return false;
        preview = Preview.NONE;
        return true;
    }

    Preview preview() { return preview; }
    String title() { return title; }
    String channel() { return channel; }
    String provider() { return provider; }
    String thumbnail() { return thumbnail; }
    int durationSec() { return durationSec; }

    // ── destinations ──────────────────────────────────────────────────────────

    /**
     * The list now. The owner's own choice survives by id while that id is in the list; else the
     * preselected one, else the first. Ignored while a send is out or after it ended.
     *
     * @param source "live", or "cache" / "fallback" for what was kept from before
     */
    boolean destinationsLoaded(List<ShareActivity.Target> list, String source) {
        if (send == Send.SENDING || send == Send.SENT || send == Send.QUEUED_OFFLINE) return false;
        // An empty list is no list: the fallback stands in, never a dead end.
        if (list == null || list.isEmpty()) return destinationsTimedOut();
        targets = new ArrayList<>(list == null ? new ArrayList<ShareActivity.Target>() : list);
        destinations = "live".equals(source) ? Destinations.READY : Destinations.OFFLINE_CACHE;
        String keep = chosenByOwner && find(chosenId) != null ? chosenId : null;
        if (keep == null) {
            chosenByOwner = false;
            for (ShareActivity.Target t : targets) if (t.preselected) { keep = t.id; break; }
            if (keep == null && !targets.isEmpty()) keep = targets.get(0).id;
        }
        chosenId = keep;
        return true;
    }

    /**
     * The list did not come in time (or came empty): This phone and the device file's "share"
     * line stand in, as a cache would, and the sheet is usable. Only while it is still loading.
     */
    boolean destinationsTimedOut() {
        if (destinations != Destinations.LOADING) return false;
        targets = new ArrayList<>(ShareActivity.fallbackList());
        destinations = Destinations.OFFLINE_CACHE;
        chosenByOwner = false;
        chosenId = null;
        for (ShareActivity.Target t : targets) if (t.preselected) { chosenId = t.id; break; }
        if (chosenId == null && !targets.isEmpty()) chosenId = targets.get(0).id;
        return true;
    }

    private boolean previewAsked;

    /** The sheet asks for its preview once, however often it loads; true the first time. */
    boolean previewAsk() {
        if (previewAsked) return false;
        previewAsked = true;
        return true;
    }

    /** The owner picked a destination. False when it is not in the list or the send has gone out. */
    boolean choose(String id) {
        if (send == Send.SENDING || send == Send.SENT || send == Send.QUEUED_OFFLINE) return false;
        if (find(id) == null) return false;
        chosenId = id;
        chosenByOwner = true;
        return true;
    }

    Destinations destinationsState() { return destinations; }
    List<ShareActivity.Target> targets() { return new ArrayList<>(targets); }
    ShareActivity.Target chosen() { return find(chosenId); }

    private ShareActivity.Target find(String id) {
        if (id == null) return null;
        for (ShareActivity.Target t : targets) if (t.id.equals(id)) return t;
        return null;
    }

    // ── send ──────────────────────────────────────────────────────────────────

    boolean canSend() {
        return (send == Send.IDLE || send == Send.FAILED) && ((lastRoute == ShareDecision.Route.JOURNAL && journalConfigured) || chosen() != null);
    }

    /** The owner tapped Send. False when there is nothing to send to or one is already out. */
    boolean beginSend() {
        if (!canSend()) return false;
        send = Send.SENDING;
        failure = null;
        return true;
    }

    /** A recreated sheet finds this share's send already out: it shows Sending and takes no second tap. */
    boolean resumeSending() {
        if (send == Send.SENDING) return false;
        send = Send.SENDING;
        failure = null;
        return true;
    }

    boolean sent(String jobId, String target) {
        if (send != Send.SENDING) return false;
        send = Send.SENT;
        this.jobId = jobId;
        this.jobTarget = target;
        return true;
    }

    boolean queuedOffline() {
        if (send != Send.SENDING) return false;
        send = Send.QUEUED_OFFLINE;
        return true;
    }

    boolean failed(String reason) {
        if (send != Send.SENDING) return false;
        send = Send.FAILED;
        failure = reason;
        return true;
    }

    Send send() { return send; }
    String jobId() { return jobId; }
    String jobTarget() { return jobTarget; }
    String failure() { return failure; }

    private static boolean blank(String s) { return s == null || s.trim().isEmpty(); }
}
