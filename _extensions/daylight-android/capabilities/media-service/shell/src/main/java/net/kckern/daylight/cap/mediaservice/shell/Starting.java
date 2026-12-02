package net.kckern.daylight.cap.mediaservice.shell;

import android.content.Intent;

/**
 * What was just tapped to play, shown by Now playing from its first frame until the player
 * has it (ops:docs/superpowers/specs/2026-11-26-phone-lookup-and-browse.md, "Nothing jumps").
 * The player resolves an item asynchronously (a list from home, a book's parts); before
 * this, Now playing opened on "Nothing playing" for that moment, which reads as a failure.
 *
 * <p>Any screen that starts playback and opens Now playing puts these extras on the Now
 * playing intent. They are plain strings so a screen in another capability (the phone
 * home's Play tab) can set them by name.
 */
final class Starting {
    static final String EXTRA_ID = "starting.id";
    static final String EXTRA_TITLE = "starting.title";
    static final String EXTRA_SUBTITLE = "starting.subtitle";
    static final String EXTRA_ART = "starting.art";
    /**
     * Now playing starts the item itself (on its own controller, once per intent), so no
     * second screen sits over it: the Play tab's cards and tiles, a media link, Play on.
     */
    static final String EXTRA_PLAY = "starting.play";
    /** With EXTRA_PLAY: the list is asked of home shuffled. */
    static final String EXTRA_SHUFFLE = "starting.shuffle";
    /**
     * With EXTRA_PLAY on a screen target: read the target first and, when it already plays something
     * else, offer the start instead of sending it (a playlist widget on a hub speaker; SpeakerBusy).
     */
    static final String EXTRA_ASK_IF_BUSY = "starting.askIfBusy";
    /**
     * With EXTRA_PLAY: the item is a film or an episode (Continue watching on the Play tab): the
     * request carries the video flag (LibraryCallback.EXTRA_VIDEO), never a guess from the id.
     */
    static final String EXTRA_VIDEO = "starting.video";
    /** With EXTRA_PLAY: start at this place, in milliseconds (0 = from the start); absent = where home says it was left. */
    static final String EXTRA_AT = "starting.at";
    /** A video tap plays as video; a video is never shuffled. */
    static boolean playsAsVideo(boolean videoExtra, boolean shuffle) { return videoExtra && !shuffle; }

    /** The place to start at in ms: 0 is "from the start" and is kept; absent (or negative) is -1, where home says. */
    static long playAt(boolean hasExtra, long value) { return hasExtra && value >= 0 ? value : -1; }

    /** The tapped item is long (a book, a talk): its chapter line is reserved from the first frame. */
    static final String EXTRA_LONG = "starting.long";
    /** The tapped row's text kind (home's textKind: scripture, talk, poem, hymn): Now playing opens its text stage at once. */
    static final String EXTRA_TEXT_KIND = "starting.textKind";
    /**
     * A verse or a paragraph found by search (readalong spec 10.3): its block. Now playing opens
     * the text at it once the text is there and plays from its start, with the block washed in
     * the accent and the seek snackbar (Undo: where the item started).
     */
    static final String EXTRA_BLOCK = "starting.block";

    /** The block an intent carries for its item, or -1 for none. */
    static int block(boolean hasExtra, int value) { return hasExtra && value >= 0 ? value : -1; }
    /**
     * What this phone's player held at the tap (its media id; "" for nothing), from the
     * tapping screen when it knows (Browse's own controller). Without it, Now playing notes
     * the previous item only from what its controller saw before the tap (notePrevious).
     */
    static final String EXTRA_PREVIOUS = "starting.previous";
    /** Beside Now playing's "target": the target's name, so no raw device id is ever shown. */
    static final String EXTRA_TARGET_NAME = "targetName";
    /** Session extra (elapsedRealtime ms): the player refused the last play request (LibraryCallback). */
    static final String EXTRA_REFUSED_AT = "start.refusedAt";
    /** The payload's code for that refusal ("unreachable", "backend_refused", "not_found", "starting", ""). */
    static final String EXTRA_REFUSED_WHY = "start.refusedWhy";
    private static final String SAVED = "starting.saved.";

    /** After this, the line says it is taking longer. */
    static final long SLOW_MS = 8_000;
    /** After this with nothing playing, it is a failure with a retry (a warm start's PlayBudget). */
    static final long GIVE_UP_MS = PlayBudget.WARM_MS;

    enum Phase { STARTING, SLOW, FAILED }

    final String target, mediaId, title, subtitle, art;
    final long askedAt;
    /** How long this start may take (PlayBudget): a cold payload or a screen has more. */
    long giveUpMs = GIVE_UP_MS;
    /** The tapped item is long: the chapter line keeps its place from the first frame. */
    boolean longForm;
    /** The tapped item is a video: a retry asks for it as one (the audio-only profile would give an mp3 copy of it). */
    boolean video;
    /** The tapped item's text kind ("" for any other item): the text stage's header and Loading from the first frame. */
    String textKind = "";
    private boolean failed;

    /**
     * How many starts were made in this process: a hand-back's pause ack plays nothing over one made since.
     * Trap for whoever moves the hand-back into the service: {@link #restore} (a recreated Now playing) also
     * counts, though nobody tapped anything; today the ack's activity is gone by then, so it does not matter.
     */
    private static final java.util.concurrent.atomic.AtomicLong MADE = new java.util.concurrent.atomic.AtomicLong();

    /** The count of starts made so far (TextStage.Rules.handBackStands). */
    static long made() { return MADE.get(); }

    Starting(String target, String mediaId, String title, String subtitle, String art, long askedAt) {
        MADE.incrementAndGet();
        this.target = nz(target);
        this.mediaId = nz(mediaId);
        this.title = nz(title);
        this.subtitle = nz(subtitle);
        this.art = nz(art);
        this.askedAt = askedAt;
    }

    /** A start known only by what was tapped (a link with no title, the mini player's entry): "Starting…" until it lands. */
    static Starting bare(String target, String mediaId, long askedAt) {
        return new Starting(target, mediaId, "", "", "", askedAt);
    }

    /**
     * The content id that was playing when the tap happened (the previous item), once known;
     * null until then. While the player still holds it, the start has not landed, whatever
     * its name or how long it has played (2026-11-27: a track tapped while another played
     * showed the old one for 3 s, because "playing for 1.5 s" counted as landed).
     */
    String previous;

    /** The tapping screen's answer (EXTRA_PREVIOUS): what the player held at the tap, "" for nothing. Wins over notePrevious. */
    void previousAtTap(String id) {
        previous = bareId(id);
    }

    /**
     * What a tapping screen passes as EXTRA_PREVIOUS: its own connected controller's item
     * ("" for none), else this phone's mini player entry, which the service reported before
     * the tap ("" when nothing is loaded). Null when it cannot know (a request still
     * resolving, another start in flight, an entry with no id): the extra is left off.
     */
    static String previousAt(boolean connected, String controllerId, net.kckern.daylight.shellkit.NowPlayingNote.Entry note) {
        if (connected) {
            if (controllerId == null) return "";
            return NowPlayingActivity.isRequest(controllerId) ? null : controllerId;
        }
        if (note == null) return "";
        return note.starting || note.mediaId.isEmpty() ? null : note.mediaId;
    }

    /**
     * With no EXTRA_PREVIOUS on the intent: the mini player's entry, read before this start
     * replaced it, is what the player held at the tap (previousAt). A fresh Now playing
     * connects after the tap, so without this the old track playing on through a slow
     * resolve would count as landed after 1.5 s. Never replaces the tap's own answer.
     */
    void previousFromNote(net.kckern.daylight.shellkit.NowPlayingNote.Entry note) {
        if (previous != null) return;
        String p = previousAt(false, null, note);
        if (p != null) previousAtTap(p);
    }

    /** An answered play request: its content id and when (elapsedRealtime). */
    private static final class Answer {
        final String id;
        final long at;
        Answer(String id, long at) { this.id = id; this.at = at; }
    }

    /** This phone's last answered play request (LibraryCallback), in this process. */
    private static volatile Answer last;

    /** This phone's player took the items answering a play request for {@code mediaId} at {@code at}. */
    static void answered(String mediaId, long at) {
        last = new Answer(bareId(cut(mediaId)), at);
    }

    static void clearForTests() { last = null; }

    /**
     * Whether a refused play request is still to be said ("Couldn't start … · tap to try again"). Two
     * requests for one start can be in flight (a track alone and its list, a tap and a retry): the
     * first answer wins, so a failure is not said when the same start was answered since this request
     * began, or when the player already holds the item. {@code beganAtMs}: elapsedRealtime when it began.
     */
    static boolean refusalStands(String requestedId, long beganAtMs, boolean playerHoldsIt) {
        if (playerHoldsIt) return false;
        Answer a = last;
        return a == null || !a.id.equals(bareId(cut(requestedId))) || a.at < beganAtMs;
    }

    /**
     * Whether the service answered this tap and the player's state was seen at or after that
     * ({@code seenAt}: the controller's last item change or its connection). Then what the
     * player holds is the answer, even the item that played before the tap: a re-tapped
     * album reloads the track that was playing (2026-11-27: it sat on "Starting…").
     */
    boolean reloadedSinceAnswer(long seenAt) {
        // This phone's answers only; a start known by no id (from the bar, a screen's) never matches one.
        if (!NowPlayingActivity.LOCAL.equals(target)) return false;
        String want = tappedId();
        Answer a = last;
        if (want.isEmpty() || a == null) return false;
        return a.at >= askedAt && seenAt >= a.at && a.id.equals(want);
    }

    private static String cut(String id) {
        if (id == null) return "";
        int bar = id.indexOf('|');
        return bar < 0 ? id : id.substring(0, bar);
    }

    /**
     * Notes what a controller saw the player holding, as of {@code seenAt} (elapsedRealtime):
     * only an item it held from before the tap is the previous one. A controller that
     * connected after the tap may already see the tapped item (a kept album resolves on the
     * phone at once, before Now playing connects); that is never "previous" (2026-11-27: it
     * was, and the album showed "Starting…" over its own playing track). Only the first
     * counted call counts.
     */
    void notePrevious(String currentId, long seenAt) {
        if (previous == null && seenAt <= askedAt) previous = bareId(currentId);
    }

    /**
     * True while {@code id} (a player's media id: "plex:1", "p:plex:1|plex:9", "c:plex:2")
     * is not what was tapped: Now playing, the mini player and the queue then show only the
     * tapped item, never this one. A tapped list ("c:") matches its own id; a tapped track
     * ("p:id|parent") its own id, never its parent (another track of the same album is not it).
     */
    boolean suppresses(String id) {
        String want = tappedId();
        if (want.isEmpty() || id == null) return true;
        // A shared playlist starts as the playlist ("share:pl-<id>") and lands as one of its items ("share:pl-<id>:<i>").
        boolean playlist = want.matches("share:pl-[0-9a-f]{8}");
        for (String part : id.split("\\|")) {
            String bare = bareId(part);
            if (want.equals(bare)) return false;
            if (playlist && bare.startsWith(want + ":") && bare.substring(want.length() + 1).matches("[0-9]{1,4}")) return false;
        }
        return true;
    }

    /**
     * Whether the player now holds the tapped item: never while it shows our own request or
     * still holds the previous item; at once when its item or list is the tapped id; else on
     * a change after the tap, a matching name, or (connected after the change) playing a while.
     */
    boolean landed(String currentId, String listId, boolean request, boolean changedSinceTap,
                   boolean nameMatches, boolean playingAWhile) {
        return landed(currentId, listId, request, changedSinceTap, nameMatches, playingAWhile, false);
    }

    /** As above; {@code reloaded}: the service answered this tap and the player changed since (reloadedSinceAnswer). */
    boolean landed(String currentId, String listId, boolean request, boolean changedSinceTap,
                   boolean nameMatches, boolean playingAWhile, boolean reloaded) {
        return landed(currentId, listId, request, changedSinceTap, nameMatches, playingAWhile, reloaded, null);
    }

    /**
     * As above; {@code heldShare}: the share the player's current item carries as metadata (a screen's
     * {@code currentItem.share}), or null. A share lands only as that very share (ShareMatch): the video's own id
     * with this share's metadata, or its legacy id; never the same video played from a menu.
     */
    boolean landed(String currentId, String listId, boolean request, boolean changedSinceTap,
                   boolean nameMatches, boolean playingAWhile, boolean reloaded, ShareRef heldShare) {
        if (request) return false;
        // A shared video lands only as that very item (never "something is playing").
        if (isShare()) return currentId != null && !currentId.isEmpty() && holdsShare(currentId, heldShare);
        if (reloaded && currentId != null && !currentId.isEmpty()) return true;
        if (currentId != null && !currentId.isEmpty() && !suppresses(currentId)) return true;
        if (listId != null && !listId.isEmpty() && mediaId.startsWith("c:") && !suppresses(listId)) return true;
        if (previous != null && !previous.isEmpty() && previous.equals(bareId(currentId))) return false;
        return changedSinceTap || nameMatches || playingAWhile;
    }

    /** The tapped item's own content id: "plex:2" for "c:plex:2" and for "p:plex:2|plex:1". */
    String tappedId() {
        String id = mediaId;
        int bar = id.indexOf('|');
        if (bar >= 0) id = id.substring(0, bar);
        return bareId(id);
    }

    private static String bareId(String id) {
        if (id == null) return "";
        String t = id.trim();
        return t.length() > 2 && t.charAt(1) == ':' && (t.charAt(0) == 'c' || t.charAt(0) == 'p') ? t.substring(2) : t;
    }

    /** The starting item an intent carries for {@code target}, or null when it carries none. */
    static Starting from(Intent intent, String target, long now) {
        if (intent == null) return null;
        Starting s = of(target, now, intent.getStringExtra(EXTRA_ID), intent.getStringExtra(EXTRA_TITLE),
                intent.getStringExtra(EXTRA_SUBTITLE), intent.getStringExtra(EXTRA_ART),
                intent.getBooleanExtra(EXTRA_PLAY, false), intent.getBooleanExtra(EXTRA_LONG, false),
                intent.hasExtra(EXTRA_PREVIOUS) ? intent.getStringExtra(EXTRA_PREVIOUS) : null);
        return s == null ? null : s.withTextKind(intent.getStringExtra(EXTRA_TEXT_KIND));
    }

    /** Sets the tapped item's text kind: one of home's four, else "". */
    Starting withTextKind(String kind) {
        textKind = TextFields.kind(kind);
        return this;
    }

    /**
     * The starting item from an intent's extras ({@code previous} null when the intent has no
     * EXTRA_PREVIOUS), or null when it carries none. Pure.
     */
    static Starting of(String target, long now, String id, String title, String subtitle, String art,
                       boolean play, boolean longForm, String previous) {
        // A start Now playing makes itself may come with only an id (a media link); any
        // start with an id is shown starting, never as whatever played before it.
        if ((title == null || title.trim().isEmpty()) && !play && (id == null || id.trim().isEmpty())) return null;
        Starting s = new Starting(target, id, title == null ? "" : title.trim(), subtitle, art, now);
        s.longForm = longForm;
        if (previous != null) s.previousAtTap(previous);
        return s;
    }

    /**
     * What a screen is asked to load for a media id: {"queue", content id} for a list
     * ("c:"), {"play", content id} for an item ("p:id" or "p:id|parent"), or null for
     * anything else.
     */
    static String[] screenLoad(String mediaId) {
        if (mediaId == null || mediaId.length() < 3 || mediaId.charAt(1) != ':') return null;
        String rest = mediaId.substring(2);
        if (mediaId.startsWith("c:")) return rest.isEmpty() ? null : new String[] { "queue", rest };
        if (!mediaId.startsWith("p:")) return null;
        int bar = rest.indexOf('|');
        String id = bar < 0 ? rest : rest.substring(0, bar);
        return id.isEmpty() ? null : new String[] { "play", id };
    }

    /** Puts the starting item on a Now playing intent (a title or an id; the rest may be empty). */
    static Intent put(Intent intent, String mediaId, String title, String subtitle, String art) {
        if ((title == null || title.trim().isEmpty()) && (mediaId == null || mediaId.trim().isEmpty())) return intent;
        return intent.putExtra(EXTRA_ID, nz(mediaId)).putExtra(EXTRA_TITLE, nz(title).trim())
                .putExtra(EXTRA_SUBTITLE, nz(subtitle)).putExtra(EXTRA_ART, nz(art));
    }

    /** Kept over a rotation or a recreated screen: askedAt is elapsedRealtime, which survives both. */
    void save(android.os.Bundle out) {
        out.putString(SAVED + "target", target);
        out.putString(SAVED + "id", mediaId);
        out.putString(SAVED + "title", title);
        out.putString(SAVED + "subtitle", subtitle);
        out.putString(SAVED + "art", art);
        out.putLong(SAVED + "at", askedAt);
        if (previous != null) out.putString(SAVED + "previous", previous);
        out.putBoolean(SAVED + "failed", failed);
        out.putLong(SAVED + "budget", giveUpMs);
        out.putBoolean(SAVED + "long", longForm);
        out.putString(SAVED + "textKind", textKind);
    }

    static Starting restore(android.os.Bundle saved) {
        if (saved == null || saved.getString(SAVED + "title") == null) return null;
        Starting s = new Starting(saved.getString(SAVED + "target"), saved.getString(SAVED + "id"), saved.getString(SAVED + "title"),
                saved.getString(SAVED + "subtitle"), saved.getString(SAVED + "art"), saved.getLong(SAVED + "at"));
        if (saved.getBoolean(SAVED + "failed")) s.fail();
        s.giveUpMs = saved.getLong(SAVED + "budget", GIVE_UP_MS);
        s.longForm = saved.getBoolean(SAVED + "long", false);
        s.previous = saved.getString(SAVED + "previous");
        s.withTextKind(saved.getString(SAVED + "textKind"));
        return s;
    }

    /** The player reported an error, or refused the request, before it had the item. */
    void fail() { failed = true; }

    // ── a shared video's start ───────────────────────────────────────────────

    /** A share is never given up on by the clock: its own run says when it failed (ShareRun). */
    static final long SHARE_NO_BUDGET_MS = Long.MAX_VALUE / 4;

    private String live = "";
    private String shareWords = "";
    private ShareWords.Actions shareActions = ShareWords.Actions.NONE;
    private boolean shareFailed;

    /** A shared video's start: its title, the channel as the by-line, its cover, a live line instead of "Starting…". */
    static Starting share(String target, long now, String mediaId, String title, String channel, String art) {
        Starting s = new Starting(target, mediaId, title, channel, art, now);
        s.giveUpMs = SHARE_NO_BUDGET_MS;
        return s;
    }

    boolean isShare() { return tappedId().startsWith("share:"); }

    /** What says a player holds this share (its job or playlist and its own id); null: the legacy id alone (suppresses). */
    ShareMatch shareMatch;

    /** Whether {@code id} (with the share its metadata names, or null) is this share. */
    boolean holdsShare(String id, ShareRef heldShare) {
        if (shareMatch != null) return shareMatch.holds(id, heldShare);
        return !suppresses(id);
    }

    /** What a share is doing now ("Fetching 40%"), shown in place of the generic line. */
    void live(String line) { live = line == null ? "" : line; }

    /** The share failed: the frame keeps the video and says these words, with these ways on. */
    void shareFailed(String words, ShareWords.Actions actions) {
        shareFailed = true;
        shareWords = words == null ? "" : words;
        shareActions = actions == null ? ShareWords.Actions.NONE : actions;
    }

    /** The share is being tried again: the failure goes, the frame is the start frame again. */
    void shareRetrying() {
        shareFailed = false;
        shareWords = "";
    }

    boolean shareFailed() { return shareFailed; }
    String shareWords() { return shareWords; }
    ShareWords.Actions shareActions() { return shareActions; }

    /** Why it was refused, as the line says it ("" when not known). */
    private String why = "";

    /** Refused, with the payload's code and whether Android has a working network (audit: one line for every cause). */
    void fail(String code, boolean online) {
        failed = true;
        why = whyWords(code, online);
    }

    static String whyWords(String code, boolean online) {
        String c = code == null ? "" : code;
        if (c.contains("starting")) return "still starting up";
        if (c.contains("not_found") || c.contains("bad_request")) return "home does not have it";
        if (c.contains("refused") || c.contains("forbidden")) return "home refused this phone";
        if (c.contains("unreachable") || c.contains("timeout")) return online ? "home isn't answering" : "offline";
        return "";
    }

    Phase phase(long now) {
        if (isShare()) return failed ? Phase.FAILED : Phase.STARTING;
        if (failed || now - askedAt >= giveUpMs) return Phase.FAILED;
        return now - askedAt >= SLOW_MS ? Phase.SLOW : Phase.STARTING;
    }

    /** The status line while starting; {@code where} is "" on this phone, or a screen's name. */
    String line(long now, String where) {
        if (!live.isEmpty()) return live;
        if (phase(now) == Phase.SLOW) return where.isEmpty() ? "Still starting… home is slow" : "Still starting on " + where + "…";
        return where.isEmpty() ? "Starting…" : "Starting on " + where + "…";
    }

    /** The line shown under the real state once starting failed (tappable to retry on this phone). */
    String failedLine(String where) {
        String what = title.isEmpty() ? "it" : title;
        if (!where.isEmpty()) return where + " didn't start " + what + (why.isEmpty() ? "" : ": " + why);
        String head = "Couldn't start " + what + (why.isEmpty() ? "" : ": " + why);
        return mediaId.isEmpty() ? head : head + " · tap to try again";
    }

    /** True when a retry is possible (this phone, failed, and the id is known). */
    boolean retryable(long now) {
        return phase(now) == Phase.FAILED && !mediaId.isEmpty();
    }

    private static String nz(String s) { return s == null ? "" : s; }
}
