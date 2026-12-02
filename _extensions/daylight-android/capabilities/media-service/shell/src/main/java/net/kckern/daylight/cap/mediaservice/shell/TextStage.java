package net.kckern.daylight.cap.mediaservice.shell;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import net.kckern.daylight.shellkit.BottomSheet;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.UiTelemetry;

import org.json.JSONObject;

import java.util.Locale;
import java.util.Map;

/**
 * Now playing's text stage (spec 5.1, 5.2, 5.5 to 5.8): the header (title, byline), the
 * {@link ReadingView} and the {@link CompactTransport} in one column; in two panes only the text
 * (the deck sits beside it). Holds the current item's text, its marks and the loading, none and
 * failed states, so {@link NowPlayingActivity} only switches stages, asks for the text when an
 * item opens or changes, and passes the position each tick. The decisions are {@link Rules}
 * (pure). Telemetry never carries words or titles.
 *
 * Seams for later tasks: {@link Host#onBlockTap}, {@link Host#onBlockHold} and
 * {@link Host#onReadingHere} (touch and anchors), {@link #model()} and {@link #starts()} (the
 * timing a seek or an anchor is measured against), {@link #reading()} (rotation restore by block),
 * {@link #view()} (a talk's picture docks above the text). {@link #release()} when the screen goes.
 */
final class TextStage {
    private static final String TAG = "Daylight-Media";
    /** No answer this long: the text failed (spec 5.7). */
    static final long GIVE_UP_MS = 10_000;
    /** On an item change the old text stays this long for a warm answer to replace it in one frame, before Loading shows. */
    static final long LOADING_GRACE_MS = 120;
    static final long FADE_MS = 150;
    /** The resume line stays this long under the header (spec 5.9). */
    static final long RESUME_LINE_MS = 4_000;

    /** {@code text.route-missing} is said once per process. */
    private static volatile boolean routeMissingSaid;

    /** The stage an item opens on: the text, the cover, or whatever is up (the next item of a queue). */
    enum Open { TEXT, COVER, KEEP }

    /** What an answer does: the text is there, back to the cover (with the none snackbar or quietly), or the failed line. */
    enum Show { TEXT, COVER, COVER_WITH_SNACK, FAILED }

    /** The current item's text: not a text item or home has none, asking, drawn, or failed. */
    enum Phase { NONE, LOADING, TEXT, FAILED }

    interface Host {
        /** Ask home for {@code id}'s text again (Try again). */
        void askText(String id);
        void note(String name, Object... kv);
        /** A tap on a timed block (touch, a later task). */
        default void onBlockTap(int block) { }
        /** A press and hold on a timed block (the hold sheet, a later task). */
        default void onBlockHold(int block, View anchor) { }
        /** TalkBack's "The reading is here" (anchors, a later task). */
        default void onReadingHere(int block) { }
        /** Whether the player means to play (false: the item was opened paused). */
        default boolean playWhenReady() { return true; }
    }

    /** The track-text op's answer, read (spec 4.2; B3's shapes). */
    static final class Answer {
        enum Kind { TEXT, NONE, FAILED }

        final Kind kind;
        final TextModel model;
        /** kept, warm or network ("" when failed). */
        final String from;
        final String etag;
        /** offline, timeout or http_n when failed, else "". */
        final String why;
        /** A home older than the route (404 on the route itself). */
        final boolean routeMissing;
        /** A queued anchor for this item was refused by home since it was last asked. */
        final boolean anchorRefused;
        /** Kept on this phone, offline, and its text was never fetched (spec 6.2): none, said under the titles. */
        final boolean notKept;

        Answer(Kind kind, TextModel model, String from, String etag, String why, boolean routeMissing, boolean anchorRefused) {
            this(kind, model, from, etag, why, routeMissing, anchorRefused, false);
        }

        Answer(Kind kind, TextModel model, String from, String etag, String why, boolean routeMissing, boolean anchorRefused,
               boolean notKept) {
            this.kind = kind; this.model = model; this.from = from; this.etag = etag; this.why = why;
            this.routeMissing = routeMissing; this.anchorRefused = anchorRefused; this.notKept = notKept;
        }

        static Answer failed(String why) { return new Answer(Kind.FAILED, null, "", "", why, false, false); }
    }

    /** The text-anchor op's answer, read (B3's shapes). */
    static final class AnchorReply {
        enum Kind { NOW, QUEUED, REFUSED }

        final Kind kind;
        /** Home's merged timing on {@link Kind#NOW} (null when it sent none). */
        final JSONObject timing;
        /** Why it was refused: home's (order, rev, not-timed, position), emulator_read_only, or offline. */
        final String why;
        /** Home itself answered the refusal (it was sent). */
        final boolean byHome;

        AnchorReply(Kind kind, JSONObject timing, String why, boolean byHome) {
            this.kind = kind; this.timing = timing; this.why = why; this.byHome = byHome;
        }

        /** The snackbar's words (spec 12). */
        String words() {
            switch (kind) {
                case NOW: return TextWords.ANCHOR_OK;
                case QUEUED: return TextWords.ANCHOR_QUEUED;
                default: return TextWords.ANCHOR_REFUSED;
            }
        }

        /** {@code text.anchor}'s {@code sent}: now (home answered), queued, or none (never reached home). */
        String sent() {
            if (kind == Kind.QUEUED) return "queued";
            return kind == Kind.NOW || byHome ? "now" : "none";
        }
    }

    /** An anchor made here ({@link #makeAnchor}): {@code accepted} false when it would put blocks out of order. */
    static final class Made {
        final String id, rev, kind;
        final int block;
        final long positionMs, deltaMs;
        final boolean accepted;

        Made(String id, String rev, String kind, int block, long positionMs, long deltaMs, boolean accepted) {
            this.id = id; this.rev = rev; this.kind = kind; this.block = block;
            this.positionMs = positionMs; this.deltaMs = deltaMs; this.accepted = accepted;
        }
    }

    /** The text stage's decisions. Pure. */
    static final class Rules {
        private Rules() { }

        /** A block's place in the text, 0 to 100 ({@code text.seek}'s blockPct). */
        static int blockPct(int block, int blocks) {
            if (blocks <= 1 || block <= 0) return 0;
            if (block >= blocks - 1) return 100;
            return Math.round(100f * block / (blocks - 1));
        }

        /** The position minus what the timing said for the block (0 when the block has no start). */
        static long anchorDelta(long[] starts, int block, long positionMs) {
            if (starts == null || block < 0 || block >= starts.length || starts[block] < 0) return 0;
            return positionMs - starts[block];
        }

        /** The marks (the blocks' starts) are to be built: text and a duration, and none built for that duration yet. */
        static boolean marksDue(boolean hasText, long durationMs, boolean haveMarks, long marksFor) {
            return hasText && durationMs > 0 && (!haveMarks || marksFor != durationMs);
        }

        /** What a search hit's block (Starting.EXTRA_BLOCK) does on a tick (readalong spec 10.3). */
        enum SearchStep { WAIT, PLAY, DROP }

        /**
         * A search hit's block is armed at the tap when its item is the one already up with its
         * text (no new text answer will come to arm it); otherwise when that text answers.
         */
        static boolean searchBlockNow(boolean sameLeaf, boolean hasText) { return sameLeaf && hasText; }

        /**
         * A search hit's block on a tick: played once it is armed, its item is up, the blocks' starts
         * are known and no start is still landing (the tap's own load would put the place back);
         * dropped once its item was up and another one is now (no stale seek on a later return);
         * else it waits (the old item, or none while the start lands).
         *
         * @param nowLeaf the item the text is open for ("" while a start lands), canonical
         * @param forLeaf the hit's item, canonical
         * @param seen    {@code forLeaf} has been the item up since the tap
         */
        static SearchStep searchBlockStep(boolean armed, boolean seen, String nowLeaf, String forLeaf, boolean startsKnown, boolean startLanding) {
            boolean same = !nowLeaf.isEmpty() && nowLeaf.equals(forLeaf);
            if (!same) return seen && !nowLeaf.isEmpty() ? SearchStep.DROP : SearchStep.WAIT;
            return armed && startsKnown && !startLanding ? SearchStep.PLAY : SearchStep.WAIT;
        }

        /** Where a tap on {@code block} plays from: its start, or -1 (a heading, a note, no timing yet). */
        static long seekTarget(long[] starts, int block) {
            if (starts == null || block < 0 || block >= starts.length) return -1;
            return starts[block] < 0 ? -1 : starts[block];
        }

        /** {@code text.seek}'s target: "screen" when a tap seeks a screen (an absolute seek, P16), else "local". */
        static String seekTargetWord(boolean remote) { return remote ? "screen" : "local"; }

        /**
         * Moving a screen's text item to This phone: the play request's id ({@code p:} + its canonical id), or
         * null when the screen's item is not a text item (anything else moves as before: the phone shows its own
         * queue). Spec 7.7.
         */
        static String handBackId(String contentId, String textKind) {
            if (textKind == null || textKind.isEmpty() || TextIds.kindOf(contentId).isEmpty()) return null;
            return "p:" + TextIds.leafCanonical(contentId);
        }

        /**
         * The screen's answer to the hand-back's pause: null when it took it (the phone starts), else the words
         * to show, the screen's own refusal ({@link ScreenPlayer#commandLine}); no answer is a refusal too.
         */
        static String handBackRefusal(org.json.JSONObject reply, String screen) {
            if (ScreenCommands.acked(reply)) return null;
            String words = ScreenPlayer.commandLine(reply, screen);
            return words.isEmpty() ? "Not confirmed by " + screen : words;
        }

        /**
         * Whether the hand-back still plays when the screen's pause ack lands (up to PlayBudget.SCREEN_MS later):
         * not when a start was made here since ({@link Starting#made()} moved, even one that already landed) or a
         * play request waiting then is not the one waiting now. The person's own start stands.
         */
        static boolean handBackStands(long madeThen, String playIdThen, long madeNow, String playIdNow) {
            return madeThen == madeNow && java.util.Objects.equals(playIdThen, playIdNow);
        }

        /**
         * {@code text.shown} is due: the text is drawn and the sound has started, or the item is going with
         * the text drawn and no sound yet (said then, with no msAfterSound), or it was drawn over a paused
         * item ({@link #shownPaused}). Said once.
         */
        static boolean shownDue(boolean noted, long shownAt, long soundAt, boolean leaving, boolean pausedAtDraw) {
            return !noted && shownAt >= 0 && (soundAt >= 0 || leaving || pausedAtDraw);
        }

        /**
         * {@code text.shown}'s paused: the item was paused when its text was drawn and no sound had started, so it
         * is said at draw, without msAfterSound (how long the person waits to press play is not a latency).
         */
        static boolean shownPaused(boolean pausedAtDraw, long soundAt) {
            return pausedAtDraw && soundAt < 0;
        }

        /** {@code text.shown}'s msAfterSound: negative when the text came first; null when no sound came. */
        static Long msAfterSound(long shownAt, long soundAt) {
            return soundAt < 0 ? null : shownAt - soundAt;
        }

        /** Where it resumes here: exactly the screen's position; the start when the screen was at or past its end. */
        static long handBackAt(long screenPositionMs, long durationMs) {
            if (screenPositionMs <= 0 || (durationMs > 0 && screenPositionMs >= durationMs)) return 0;
            return screenPositionMs;
        }

        /** Undo's position: the one before the tap, only while the same item plays; else -1. */
        static long undoTarget(String tappedItem, String currentItem, long before) {
            if (before < 0 || tappedItem == null || !tappedItem.equals(currentItem)) return -1;
            return before;
        }

        /** The seek snackbar's words; "about" unless home measured it and no anchor here moved it. Null for an untimed block. */
        static String seekWords(TextModel m, int block, boolean localAnchors) {
            String name = m == null ? null : m.blockName(block);
            if (name == null) return null;
            TextModel.Source s = localAnchors ? TextModel.Source.ANCHORED : m.source;
            return TextWords.seek(name, s);
        }

        /** Home's own anchors (its starts when its timing is anchored), the ones it checks a new anchor against; else null. */
        static long[] homeAnchors(TextModel m) {
            return m != null && m.source == TextModel.Source.ANCHORED ? m.homeStarts : null;
        }

        /**
         * The text-anchor op's reply. Null or unreadable (the call timed out, was interrupted, Now
         * playing closed): not a refusal; the payload may still send it, so it waits like a queued
         * one. Refused: home's 409 (its why), emulator_read_only, or any other failed answer, named
         * http_n by the status the payload gives (home's 4xx) or by its error.
         */
        static AnchorReply anchorReply(String reply) {
            if (reply == null) return new AnchorReply(AnchorReply.Kind.QUEUED, null, "unanswered", false);
            JSONObject o;
            try { o = new JSONObject(reply); } catch (Exception unreadable) {
                return new AnchorReply(AnchorReply.Kind.QUEUED, null, "unanswered", false);
            }
            if (o.optBoolean("ok", false)) {
                if ("queued".equals(o.optString("sent", ""))) return new AnchorReply(AnchorReply.Kind.QUEUED, null, "", false);
                return new AnchorReply(AnchorReply.Kind.NOW, o.optJSONObject("timing"), "", true);
            }
            if (o.optBoolean("refused", false)) return new AnchorReply(AnchorReply.Kind.REFUSED, null, o.optString("why", ""), true);
            String error = o.optString("error", "");
            if ("emulator_read_only".equals(error)) return new AnchorReply(AnchorReply.Kind.REFUSED, null, error, false);
            int status = o.optInt("status", 0);
            if (status > 0) return new AnchorReply(AnchorReply.Kind.REFUSED, null, "http_" + status, true);
            return new AnchorReply(AnchorReply.Kind.REFUSED, null, "http_" + statusOf(error), false);
        }

        /** No payload is attached to take it at all: refused (nothing will ever send it). */
        static AnchorReply anchorAbsent() {
            return new AnchorReply(AnchorReply.Kind.REFUSED, null, "no_payload", false);
        }

        private static int statusOf(String error) {
            switch (error) {
                case "bad_request": return 400;
                case "not_found": return 404;
                case "not_configured": return 503;
                default: return 502;
            }
        }

        /**
         * The stage for an item: a non-text item is the cover's; the next item of a queue keeps
         * the stage that is up; otherwise the stage last chosen for its kind. A talk's both and
         * read are both the text stage; which of them (the picture docked over the text or not)
         * is {@link #talkOpening}.
         */
        static Open opening(String kind, String saved, boolean fromQueueAdvance) {
            String k = TextFields.kind(kind);
            if (k.isEmpty()) return Open.COVER;
            if (fromQueueAdvance) return Open.KEEP;
            return TextPrefs.stageOf(saved, k) == TextPrefs.Stage.COVER ? Open.COVER : Open.TEXT;
        }

        /**
         * A talk's mode on its text stage (spec 7.2): Watch and read unless the person hid the
         * picture ({@code read}), the copy is kept or a screen is the target.
         */
        static TalkStage.Mode talkOpening(String saved, boolean kept, boolean remote) {
            return TalkStage.opening(TextPrefs.stageOf(saved, TalkStage.TALK), kept, remote);
        }

        /** While a tapped item starts: the stage its kind opens on (the text at once for a text item, never the cover first). */
        static Open onStart(String kind, String saved) {
            return opening(kind, saved, false);
        }

        /**
         * Whether a switch is remembered as the person's choice for the kind: the Text button, the
         * cover's badge and the cover corner of the compact transport. Back only goes to the cover.
         */
        static boolean savesChoice(String how) {
            return "button".equals(how) || "badge".equals(how) || "cover".equals(how);
        }

        /** {@code fromTextStage}: the text stage was up for the previous item and stayed for this one. */
        static Show onAnswer(boolean hasText, boolean fromTextStage, boolean failed) {
            return onAnswer(hasText, fromTextStage, failed, false);
        }

        /**
         * {@code notKept}: kept, offline, its text never fetched (spec 6.2): the cover with no snackbar
         * (the status line says "Offline · the text was not kept yet"), the Text button faded.
         */
        static Show onAnswer(boolean hasText, boolean fromTextStage, boolean failed, boolean notKept) {
            if (hasText) return Show.TEXT;
            if (failed) return Show.FAILED;
            if (notKept) return Show.COVER;
            return fromTextStage ? Show.COVER_WITH_SNACK : Show.COVER;
        }

        /** The status line for a text item with none here: the offline words when its text was not kept yet, else "". */
        static String statusLine(boolean notKept) {
            return notKept ? TextWords.OFFLINE_NOT_KEPT : "";
        }

        /** {@code player.detail}'s text word: none, estimated, anchored, measured, kept or failed. */
        static String detail(TextModel.Source source, String from) {
            if ("failed".equals(from)) return "failed";
            if (source == null) return "none";
            if ("kept".equals(from)) return "kept";
            return source.name().toLowerCase(Locale.ROOT);
        }

        /** The word saved for {@code kind} when the person chooses the text ({@code text}) or the cover. */
        static String savedWord(String kind, boolean text) {
            if (!text) return TextPrefs.word(TextPrefs.Stage.COVER);
            return TextPrefs.word("talk".equals(kind) ? TextPrefs.Stage.READ : TextPrefs.Stage.TEXT);
        }

        /** As above for a talk whose text stage shows in {@code mode}: both or read, never watch. */
        static String savedWord(String kind, boolean text, TalkStage.Mode mode) {
            if (text && "talk".equals(kind) && mode != null) return TalkStage.remembered(mode);
            return savedWord(kind, text);
        }

        /** A start this far in, or more, is a resume; less is the beginning (the landing frame can be a moment late). */
        static final long RESUME_FLOOR_MS = 2_000;

        /**
         * Whether an item that started at {@code startPositionMs} (home's resume position, as the
         * player had it when the start landed) opens with the resume line. Hymns are not resumable
         * on home and start at the beginning (spec 5.9).
         */
        static boolean resumes(String kind, long startPositionMs) {
            String k = TextFields.kind(kind);
            return !k.isEmpty() && !"hymn".equals(k) && startPositionMs >= RESUME_FLOOR_MS;
        }

        /**
         * The start position a landed start counts with: -1 when it was found only because it had
         * been playing a while (the position is then time played since the tap, not where it started).
         */
        static long landedStartMs(long positionMs, boolean foundByPlaying) {
            return foundByPlaying ? -1 : positionMs;
        }

        /** The block marked at {@code positionMs} (as the view marks it); -1 in the lead-in, with no timing or no duration. */
        static int resumeBlock(long[] starts, long durationMs, long positionMs) {
            if (starts == null || durationMs <= 0) return -1;
            return TextTiming.marks(starts, durationMs).indexAt(positionMs);
        }

        /** The resume line: "Resumed at verse 14" when measured and no anchor here moved it, else "near". Null for no block. */
        static String resumeWords(TextModel m, int block, boolean localAnchors) {
            String name = m == null ? null : m.blockName(block);
            if (name == null) return null;
            return TextWords.resumed(name, localAnchors ? TextModel.Source.ANCHORED : m.source);
        }

        /** Hours since the item last played (wall clock, epoch ms), rounded; -1 when the time is not known (left out). */
        static long awayHours(long lastPlayedAtMs, long nowMs) {
            if (lastPlayedAtMs <= 0) return -1;
            return Math.round(Math.max(0, nowMs - lastPlayedAtMs) / 3_600_000.0);
        }

        /**
         * The stage the first item opens on after Now playing was recreated (the process was
         * stopped, or the system rebuilt the screen): the text when the text stage was up and the
         * item is a text item, whatever the kind's saved choice; otherwise as any open.
         */
        static Open reopening(String kind, String saved, boolean textWasUp) {
            if (TextFields.kind(kind).isEmpty()) return Open.COVER;
            return textWasUp ? Open.TEXT : opening(kind, saved, false);
        }

        /** Whether the text is asked: a text item that opened or changed, never the same item again. */
        static boolean asks(String id, String previous, String kind) {
            return id != null && !id.isEmpty() && !id.equals(previous) && !TextFields.kind(kind).isEmpty();
        }

        /** The track-text op's reply, read. */
        static Answer read(String reply) {
            if (reply == null) return Answer.failed("offline");
            JSONObject o;
            try { o = new JSONObject(reply); } catch (Exception unreadable) { return Answer.failed("offline"); }
            if (!o.optBoolean("ok", false)) return Answer.failed(whyOf(o));
            String from = o.optString("from", "");
            boolean refused = o.optBoolean("anchorRefused", false);
            JSONObject text = o.optJSONObject("text");
            TextModel m = text == null ? null : TextModel.parse(text);
            if (m == null) return new Answer(Answer.Kind.NONE, null, from, "", "", o.optBoolean("routeMissing", false), refused,
                    o.optBoolean("notKept", false));
            return new Answer(Answer.Kind.TEXT, m, from, o.optString("etag", ""), "", false, refused);
        }

        /** Why the op could not be asked at all (no payload, an exception on the way). */
        static String failWhy(Throwable t) {
            for (Throwable c = t; c != null; c = c.getCause() == c ? null : c.getCause()) {
                if (c instanceof java.net.SocketTimeoutException || c instanceof java.util.concurrent.TimeoutException) return "timeout";
            }
            return "offline";
        }

        /** A failed reply's why: the payload's reason first (timeout, unreachable), else its status as http_n. */
        private static String whyOf(JSONObject o) {
            String reason = o.optString("reason", "");
            if ("timeout".equals(reason)) return "timeout";
            if ("unreachable".equals(reason)) return "offline";
            switch (o.optString("error", "")) {
                case "bad_request": return "http_400";
                case "emulator_read_only": return "http_403";
                case "not_found": return "http_404";
                case "not_configured": return "http_503";
                case "unreachable": return "offline";
                default: return "http_502";
            }
        }
    }

    private final Activity activity;
    private final Host host;
    private final SharedPreferences prefs;
    /** "The reading is here" anchors made on this phone, until home has them (kept across restarts). */
    private final TextAnchorState anchors;
    private final LinearLayout root;
    private final LinearLayout header;
    private final TextView headTitle, headBy;
    /** "Resumed near verse 14", for 4 s after a resume (spec 5.9); kept in two panes, where the header is not. */
    private final TextView resumeLine;
    private final ReadingView reading;
    /** A talk's picture in Watch and read (spec 7.2), under the header and over the text; empty and gone otherwise. */
    private final FrameLayout dock;
    private final FrameLayout framed;
    private final CompactTransport transport;
    private DaylightTheme theme;

    private String id = "", kind = "", from = "";
    private Phase phase = Phase.NONE;
    /** The current item has no text because it is kept and its text was not fetched yet, offline (spec 6.2). */
    private boolean notKept;
    private TextModel model;
    private long[] starts;
    private TextTiming.Marks marks;
    private long marksFor = -1;
    private long lastPositionMs, lastDurationMs;
    private long openedAt = -1, soundAt = -1, shownAt = -1;
    private boolean shownNoted;
    /** The player was paused (not meaning to play) when this item's text was drawn. */
    private boolean pausedAtDraw;
    private int retries;
    private int step;
    private final Runnable giveUp = this::onGiveUp;
    private final Runnable showLoading = this::loadingAfterGrace;
    private final Runnable hideResume = this::resumeLineGone;
    /** The position this item started at when it is a resume (Rules.resumes), else -1; decided once, when the text is first placed. */
    private long resumeFromMs = -1;
    /** When home last heard the resumed item's place (epoch ms), 0 when not known: text.resume's awayHours. */
    private long resumeLastPlayedAtMs;
    private boolean resumeDecided;

    TextStage(Activity a, Host host, CompactTransport.Host controls) {
        this.activity = a;
        this.host = host;
        this.prefs = a.getSharedPreferences(TextPrefs.PREFS, Context.MODE_PRIVATE);
        step = TextPrefs.step(prefs);
        anchors = new TextAnchorState(TextAnchors.parse(prefs.getString(TextAnchors.PREF, null)));
        root = new LinearLayout(a);
        root.setOrientation(LinearLayout.VERTICAL);

        header = new LinearLayout(a);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setPadding(0, dp(4), 0, dp(8));
        headTitle = new TextView(a);
        headTitle.setSingleLine(true);
        headTitle.setEllipsize(TextUtils.TruncateAt.END);
        headBy = new TextView(a);
        headBy.setSingleLine(true);
        headBy.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(headTitle);
        header.addView(headBy);
        root.addView(header, new LinearLayout.LayoutParams(-1, -2));
        dock = new FrameLayout(a);
        dock.setVisibility(View.GONE);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(-1, -2);
        dlp.bottomMargin = dp(8);
        root.addView(dock, dlp);
        resumeLine = new TextView(a);
        resumeLine.setSingleLine(true);
        resumeLine.setEllipsize(TextUtils.TruncateAt.END);
        resumeLine.setPadding(0, 0, 0, dp(6));
        resumeLine.setVisibility(View.GONE);
        resumeLine.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        root.addView(resumeLine, new LinearLayout.LayoutParams(-1, -2));

        reading = new ReadingView(a);
        reading.setListener(new ReadingView.Listener() {
            @Override public void onBlockTap(int block) { host.onBlockTap(block); }
            @Override public void onBlockHold(int block, View anchor) { host.onBlockHold(block, anchor); }
            @Override public void onReadingHere(int block) { host.onReadingHere(block); }
            @Override public void onFollowChanged(boolean following, String how, long heldMs) {
                if (following) host.note("text.follow", "state", "resumed", "how", how, "heldMs", heldMs);
                else host.note("text.follow", "state", "held", "how", how);
            }
        });
        framed = reading.framed();
        root.addView(framed, new LinearLayout.LayoutParams(-1, 0, 1));

        transport = new CompactTransport(a, controls);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(-1, -2);
        tlp.topMargin = dp(4);
        root.addView(transport, tlp);
    }

    View view() { return root; }

    /** Where a talk's picture docks in one column (NowPlayingActivity puts it here or beside the text in two panes). */
    FrameLayout dock() { return dock; }

    /** Shows the dock when it holds the picture and the picture is wanted here. */
    void showDock(boolean on) {
        int want = on && dock.getChildCount() > 0 ? View.VISIBLE : View.GONE;
        if (dock.getVisibility() != want) dock.setVisibility(want);
    }

    ReadingView reading() { return reading; }

    CompactTransport transport() { return transport; }

    String id() { return id; }

    String kind() { return kind; }

    /** Where the drawn text came from (kept, warm, network; "" before an answer). */
    String from() { return from; }

    Phase phase() { return phase; }

    /** Kept, offline, and the current item's text was not kept yet: Now playing's status line says so. */
    boolean notKept() { return phase == Phase.NONE && notKept; }

    boolean hasText() { return phase == Phase.TEXT && model != null; }

    /** The drawn text, or null. */
    TextModel model() { return hasText() ? model : null; }

    /** The block starts the marks were built from (null before the duration is known). */
    long[] starts() { return starts; }

    /** Nothing above to scroll back to: a swipe down may close Now playing. */
    boolean atTop() { return !reading.canScrollVertically(-1); }

    /** Two panes: the deck sits beside the text, so no header and no compact transport here. */
    void setTwoPane(boolean two) {
        header.setVisibility(two ? View.GONE : View.VISIBLE);
        transport.setVisibility(two ? View.GONE : View.VISIBLE);
    }

    /** {@code base}: the page's theme (the text's surface); {@code accented}: with the cover's accent; {@code cover}: the cover's color. */
    void setTheme(DaylightTheme base, DaylightTheme accented, int cover) {
        theme = accented;
        // the page is the surface (paper by day, night by night), not the blurred cover
        root.setBackgroundColor(base.surface);
        reading.setTheme(base);
        reading.setAccent(cover);
        accented.style(headTitle, DaylightTheme.Type.TITLE, accented.ink, true);
        accented.style(headBy, DaylightTheme.Type.BODY, accented.inkMuted, false);
        accented.style(resumeLine, DaylightTheme.Type.LABEL, accented.inkMuted, false);
        transport.setTheme(accented);
    }

    /** The title and byline: the item's now (render), the text's own once it has arrived. */
    void setHeader(CharSequence title, CharSequence by) {
        String t = title == null ? "" : title.toString();
        String b = by == null ? "" : by.toString();
        if (hasText()) {
            if (!model.title.isEmpty()) t = model.title;
            if (!model.byline.isEmpty()) b = model.byline;
        }
        if (!t.contentEquals(headTitle.getText())) headTitle.setText(t);
        if (!b.contentEquals(headBy.getText())) headBy.setText(b);
        headBy.setVisibility(b.isEmpty() ? View.GONE : View.VISIBLE);
    }

    /**
     * An item opened or the queue moved on ({@code kind} "" for a non-text item). A text item
     * shows Loading in the text's place: at once when no text is drawn, else after a short grace
     * so a warm answer replaces the old text in one frame.
     */
    void open(String itemId, String itemKind, long now) {
        open(itemId, itemKind, now, -1);
    }

    /**
     * {@link #open}, for an item that a tap started at {@code startPositionMs} (home's resume
     * position as the player had it when the start landed; -1 when it was not started here):
     * a resume opens the text at that block with the resume line (spec 5.9).
     */
    void open(String itemId, String itemKind, long now, long startPositionMs) {
        open(itemId, itemKind, now, startPositionMs, 0);
    }

    /**
     * {@link #open(String, String, long, long)}, with when home last heard the item's place
     * ({@code lastPlayedAtMs}, epoch ms; 0 unknown): {@code text.resume} says the hours away, rounded.
     */
    void open(String itemId, String itemKind, long now, long startPositionMs, long lastPlayedAtMs) {
        noteShown(true);
        cancelTimers();
        hideResumeLine();
        startingKey = "";
        id = itemId == null ? "" : itemId;
        kind = TextFields.kind(itemKind);
        from = "";
        starts = null;
        marks = null;
        marksFor = -1;
        soundAt = -1;
        shownAt = -1;
        shownNoted = false;
        pausedAtDraw = false;
        retries = 0;
        openedAt = now;
        lastPositionMs = 0;
        lastDurationMs = 0;
        resumeDecided = false;
        resumeFromMs = Rules.resumes(kind, startPositionMs) ? startPositionMs : -1;
        resumeLastPlayedAtMs = resumeFromMs >= 0 ? lastPlayedAtMs : 0;
        notKept = false;
        transport.setHymn("hymn".equals(kind));
        if (kind.isEmpty() || id.isEmpty()) {
            phase = Phase.NONE;
            model = null;
            // not shown (the cover is up); cleared so a later text item never shows this one's text
            if (reading.model() != null) reading.setLoading(TextWords.LOADING);
            return;
        }
        phase = Phase.LOADING;
        if (reading.model() == null) reading.setLoading(TextWords.LOADING);
        else reading.postDelayed(showLoading, LOADING_GRACE_MS);
        model = null;
        reading.postDelayed(giveUp, GIVE_UP_MS);
    }

    /** The key of the start {@link #starting} last drew, so a render per frame does not redraw it. */
    private String startingKey = "";

    /**
     * A tapped text item is starting (no player item yet): the tapped row's header and Loading
     * in the text's place at once, never the previous text under the new name. Nothing is asked
     * here; {@link #open} asks when the item lands. {@code key} names the start.
     */
    void starting(String key, String itemKind, CharSequence title, CharSequence by) {
        if (key.equals(startingKey)) return;
        startingKey = key;
        noteShown(true);
        cancelTimers();
        hideResumeLine();
        resumeFromMs = -1;
        resumeLastPlayedAtMs = 0;
        resumeDecided = false;
        id = "";
        kind = TextFields.kind(itemKind);
        phase = Phase.LOADING;
        notKept = false;
        model = null;
        starts = null;
        marks = null;
        marksFor = -1;
        lastPositionMs = 0;
        lastDurationMs = 0;
        transport.setHymn("hymn".equals(kind));
        transport.setProgress(0, 0, "", "");
        reading.setLoading(TextWords.LOADING);
        setHeader(title, by);
    }

    /**
     * The screen is stopped: a text drawn with no sound yet says {@code text.shown} now (a process
     * killed in the background never reaches onDestroy). Still once per item.
     */
    void stopped() {
        noteShown(true);
    }

    /** The screen is going: no timer may fire (a closed Now playing never says the text failed). */
    void release() {
        noteShown(true);
        cancelTimers();
        hideResumeLine();
        startingKey = "";
    }

    /** Try again: ask once more, Loading meanwhile. */
    private void retry() {
        if (id.isEmpty() || kind.isEmpty()) return;
        retries++;
        cancelTimers();
        phase = Phase.LOADING;
        reading.setLoading(TextWords.LOADING);
        reading.postDelayed(giveUp, GIVE_UP_MS);
        host.askText(id);
    }

    private void loadingAfterGrace() {
        if (phase == Phase.LOADING) reading.setLoading(TextWords.LOADING);
    }

    private void onGiveUp() {
        if (phase != Phase.LOADING) return;
        fail("timeout");
        // the detail line says so too (an answer that never came sends nothing else)
        host.note("player.detail", "text", "failed", "ms", SystemClock.elapsedRealtime() - openedAt);
        Log.i(TAG, "now playing detail: text failed");
    }

    private void fail(String why) {
        cancelTimers();
        phase = Phase.FAILED;
        model = null;
        reading.setFailed(this::retry);
        host.note("text.failed", "why", why, "retry", retries);
        Log.i(TAG, "text failed: " + why + " (retry " + retries + ")");
    }

    /**
     * Home's answer for {@code forId}; null when it is for another item or the text is already
     * drawn (a text is never swapped under a reader). {@code fromTextStage}: the text stage was
     * up from the previous item. {@code parseMs}: the time the answer took to read.
     */
    Show onAnswer(String forId, Answer a, boolean fromTextStage, long parseMs, long now) {
        if (a == null || !forId.equals(id) || kind.isEmpty() || phase == Phase.TEXT) return null;
        switch (a.kind) {
            case TEXT:
                cancelTimers();
                // A queued anchor home refused since: this phone's anchors for the item go, home's timing stands.
                if (a.anchorRefused) host.note("text.anchor.result", "result", "refused", "why", "queued");
                if (anchors.onText(id, a.model, a.anchorRefused)) saveAnchors();
                draw(a.model, a.from, parseMs, now);
                return Show.TEXT;
            case NONE:
                cancelTimers();
                phase = Phase.NONE;
                model = null;
                from = a.from;
                notKept = a.notKept;
                if (a.routeMissing && !routeMissingSaid) {
                    routeMissingSaid = true;
                    host.note("text.route-missing");
                    Log.i(TAG, "text: home has no text route");
                }
                return Rules.onAnswer(false, fromTextStage, false, notKept);
            default:
                if (phase == Phase.FAILED) return null;   // the 10 s line is already up and said
                fail(a.why);
                return Rules.onAnswer(false, fromTextStage, true);
        }
    }

    /**
     * The text this screen held across a recreate, drawn again for {@code forId} without asking home;
     * {@code text.shown} was said for it already and is not said again.
     */
    Show adopt(String forId, TextModel m, String heldFrom, long now) {
        if (m == null || !forId.equals(id) || kind.isEmpty() || phase == Phase.TEXT) return null;
        shownNoted = true;
        return onAnswer(forId, new Answer(Answer.Kind.TEXT, m, heldFrom, "", "", false, false), false, 0, now);
    }

    /** {@code player.detail}'s word for the current item. */
    String detailWord() {
        return Rules.detail(hasText() ? model.source : null, phase == Phase.FAILED ? "failed" : from);
    }

    private void draw(TextModel m, String answeredFrom, long parseMs, long now) {
        boolean fade = reading.model() == null;   // over Loading or the failed line, not over the last item's text
        long t0 = SystemClock.elapsedRealtime();
        model = m;
        from = answeredFrom == null ? "" : answeredFrom;
        phase = Phase.TEXT;
        reading.setText(m, step);
        // already at the block for the current position (a resume's block), no glide
        if (lastDurationMs > 0) place(lastPositionMs, lastDurationMs, false);
        if (fade) {
            framed.animate().cancel();
            framed.setAlpha(0f);
            framed.animate().alpha(1f).setDuration(FADE_MS).start();
        }
        final int blocks = m.blocks.size();
        final String came = from;
        framed.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override public boolean onPreDraw() {
                framed.getViewTreeObserver().removeOnPreDrawListener(this);
                Log.i(TAG, "text: " + blocks + " blocks in " + (parseMs + SystemClock.elapsedRealtime() - t0) + " ms (" + came + ")");
                return true;
            }
        });
        shownAt = now;
        pausedAtDraw = !host.playWhenReady();
        noteShown(false);
    }

    /**
     * Each tick: the position, the player's duration and whether it plays. The marks are built
     * once per text and duration; the view moves only when {@code visible} (the text stage is
     * up), and a paused position does not move it.
     */
    void tick(String itemId, long positionMs, long durationMs, boolean playing, boolean visible, long now) {
        // a tick for another item (the old one, before this render opened the new) moves nothing here
        if (itemId == null || !itemId.equals(id)) return;
        lastPositionMs = positionMs;
        lastDurationMs = durationMs;
        if (playing && soundAt < 0) {
            soundAt = now;
            noteShown(false);   // a text drawn before the sound is said now, msAfterSound negative
        }
        // The starts are known whatever stage is up: a search hit plays from its block over the cover too.
        buildMarks(durationMs);
        if (visible) place(positionMs, durationMs, playing);
        // the text was not in view when it came (the cover is up): no resume line later
        else if (hasText() && durationMs > 0) resumeDecided = true;
    }

    /** The blocks' starts and marks for this text and duration (pure TextTiming; once per duration). */
    private void buildMarks(long durationMs) {
        if (!Rules.marksDue(hasText(), durationMs, marks != null, marksFor)) return;
        Map<Integer, Long> local = anchors.local(id, model);
        starts = TextTiming.starts(model, durationMs, local.isEmpty() ? null : local);
        marks = TextTiming.marks(starts, durationMs);
        marksFor = durationMs;
    }

    private void place(long positionMs, long durationMs, boolean animate) {
        if (!hasText() || durationMs <= 0) return;
        buildMarks(durationMs);
        reading.setPosition(marks, positionMs, animate);
        resumeOnce();
    }

    /**
     * The resume line and {@code text.resume}, once per item, the first time the text is placed with
     * a duration: the block it opened at, "Resumed near verse 14" for 4 s. {@code awayHours} (hours
     * since the place was heard, rounded to the nearest) only when that time is known (home's
     * {@code lastPlayedAt}, or the phone's own for a kept copy).
     */
    private void resumeOnce() {
        if (resumeDecided || resumeFromMs < 0 || !hasText() || lastDurationMs <= 0) return;
        resumeDecided = true;
        long at = lastPositionMs > 0 ? lastPositionMs : resumeFromMs;
        int block = Rules.resumeBlock(starts, lastDurationMs, at);
        String words = Rules.resumeWords(model, block, hasLocalAnchors());
        long away = Rules.awayHours(resumeLastPlayedAtMs, System.currentTimeMillis());
        if (away >= 0) host.note("text.resume", "kind", kind, "timing", timingWord(), "awayHours", away);
        else host.note("text.resume", "kind", kind, "timing", timingWord());
        Log.i(TAG, "text resume at block " + block);
        if (words == null) return;
        resumeLine.setText(words);
        resumeLine.setVisibility(View.VISIBLE);
        resumeLine.removeCallbacks(hideResume);
        resumeLine.postDelayed(hideResume, RESUME_LINE_MS);
    }

    private void resumeLineGone() { resumeLine.setVisibility(View.GONE); }

    private void hideResumeLine() {
        resumeLine.removeCallbacks(hideResume);
        resumeLine.setVisibility(View.GONE);
    }

    /** The last position a tick gave for this item (what a tap's Undo and an anchor are measured from). */
    long positionMs() { return lastPositionMs; }

    /** Whether anchors made here move this item's timing (the seek words say "about"). */
    boolean hasLocalAnchors() { return hasText() && !anchors.local(id, model).isEmpty(); }

    /** {@code text.seek}'s and {@code text.anchor}'s timing word: home's source, anchored once an anchor here moved it. */
    String timingWord() {
        if (!hasText()) return "none";
        return TextTiming.sourceWith(model, anchors.local(id, model)).name().toLowerCase(Locale.ROOT);
    }

    /**
     * "The reading is here" on {@code block} at the current position: recorded and re-fitted at
     * once (the mark moves on this call) when it keeps the blocks in order; a {@link Made} with
     * {@code accepted} false, and nothing changed, when it would not (home would refuse it).
     * Null when there is nothing to anchor (no text, an untimed block, no duration yet).
     */
    Made makeAnchor(int block) {
        if (!hasText()) return null;
        Made made = anchors.make(model, id, kind, starts, block, lastPositionMs);
        if (made != null && made.accepted) {
            saveAnchors();
            refit();
        }
        return made;
    }

    /**
     * Home's (or the payload's) answer to an anchor made here. Taken: home's merged timing replaces
     * the text's and what home now has is no longer kept here. Queued: the anchor stays here until
     * home has it. Refused: it is dropped and the timing is home's again (never one that differs).
     */
    void onAnchorReply(Made made, AnchorReply r) {
        TextAnchorState.Applied a = anchors.onReply(hasText() ? model : null, id, made, r);
        if (hasText() && a.model != null) model = a.model;
        if (a.save) saveAnchors();
        if (a.refit) refit();
    }

    /** The marks are built again from the timing and the anchors, and the view moves now. */
    private void refit() {
        marks = null;
        marksFor = -1;
        if (lastDurationMs > 0) place(lastPositionMs, lastDurationMs, false);
    }

    private void saveAnchors() {
        prefs.edit().putString(TextAnchors.PREF, anchors.anchors().toJson().toString()).apply();
    }

    /** Follow again ({@code why}: seek, …) when a text is drawn. */
    void follow(String why) {
        if (hasText()) reading.follow(why);
    }

    /**
     * text.shown, once per item: msAfterSound is how long after this item's sound started the text
     * was drawn, negative when the text came first (said when the sound starts). {@code leaving}:
     * the item is going (another opens, the screen closes); a text drawn with no sound yet is said
     * then, without msAfterSound.
     */
    private void noteShown(boolean leaving) {
        if (model == null || !Rules.shownDue(shownNoted, shownAt, soundAt, leaving, pausedAtDraw)) return;
        shownNoted = true;
        String timing = model.source.name().toLowerCase(Locale.ROOT);
        Long afterSound = Rules.msAfterSound(shownAt, soundAt);
        if (Rules.shownPaused(pausedAtDraw, soundAt)) {
            host.note("text.shown", "kind", kind, "blocks", model.blocks.size(), "timing", timing,
                    "from", from, "msFromOpen", shownAt - openedAt, "paused", true);
        } else if (afterSound != null) {
            host.note("text.shown", "kind", kind, "blocks", model.blocks.size(), "timing", timing,
                    "from", from, "msFromOpen", shownAt - openedAt, "msAfterSound", afterSound);
        } else {
            host.note("text.shown", "kind", kind, "blocks", model.blocks.size(), "timing", timing,
                    "from", from, "msFromOpen", shownAt - openedAt);
        }
    }

    private void cancelTimers() {
        reading.removeCallbacks(giveUp);
        reading.removeCallbacks(showLoading);
    }

    // ---- Aa ----

    /** The Aa sheet (spec 5.5): five sizes as five "A"s, the chosen one in the accent; a pick applies at once. */
    void showSizes(View anchor) {
        BottomSheet sheet = new BottomSheet(activity);
        if (anchor != null) sheet.anchorAbove(anchor);
        DaylightTheme t = theme != null ? theme : sheet.theme();
        LinearLayout body = sheet.body();
        body.setPadding(dp(20), 0, dp(20), dp(8));
        TextView title = t.text(activity, TextWords.AA_TITLE, DaylightTheme.Type.TITLE, t.ink, true);
        body.addView(title, new LinearLayout.LayoutParams(-1, -2));
        LinearLayout row = new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        for (int i = 0; i < TextPrefs.SP.length; i++) {
            final int s = i + 1;
            TextView a = new TextView(activity);
            a.setText("A");
            a.setGravity(Gravity.CENTER);
            a.setMinHeight(dp(56));
            a.setTypeface(t.face(s == step));
            a.setTextSize(TypedValue.COMPLEX_UNIT_SP, TextPrefs.SP[i]);
            a.setTextColor(s == step ? t.primary : t.ink);
            a.setBackground(t.pressable(null));
            a.setContentDescription("Text size " + s + " of " + TextPrefs.SP.length);
            a.setSelected(s == step);
            a.setOnClickListener(v -> {
                pickStep(s);
                sheet.dismiss();
            });
            UiTelemetry.tag(a, "text.size");
            row.addView(a, new LinearLayout.LayoutParams(0, -2, 1));
        }
        body.addView(row, new LinearLayout.LayoutParams(-1, -2));
        sheet.show();
    }

    private void pickStep(int s) {
        if (!TextPrefs.validStep(s)) return;
        step = s;
        TextPrefs.setStep(prefs, s);
        reading.setStep(s);
        host.note("text.size", "step", s);
    }

    private int dp(int v) { return Math.round(v * activity.getResources().getDisplayMetrics().density); }
}
