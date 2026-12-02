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

        Answer(Kind kind, TextModel model, String from, String etag, String why, boolean routeMissing, boolean anchorRefused) {
            this.kind = kind; this.model = model; this.from = from; this.etag = etag; this.why = why;
            this.routeMissing = routeMissing; this.anchorRefused = anchorRefused;
        }

        static Answer failed(String why) { return new Answer(Kind.FAILED, null, "", "", why, false, false); }
    }

    /** The text stage's decisions. Pure. */
    static final class Rules {
        private Rules() { }

        /**
         * The stage for an item: a non-text item is the cover's; the next item of a queue keeps
         * the stage that is up; otherwise the stage last chosen for its kind (a talk's both and
         * read open the text until its picture stages exist).
         */
        static Open opening(String kind, String saved, boolean fromQueueAdvance) {
            String k = TextFields.kind(kind);
            if (k.isEmpty()) return Open.COVER;
            if (fromQueueAdvance) return Open.KEEP;
            return TextPrefs.stageOf(saved, k) == TextPrefs.Stage.COVER ? Open.COVER : Open.TEXT;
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
            if (hasText) return Show.TEXT;
            if (failed) return Show.FAILED;
            return fromTextStage ? Show.COVER_WITH_SNACK : Show.COVER;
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
            if (m == null) return new Answer(Answer.Kind.NONE, null, from, "", "", o.optBoolean("routeMissing", false), refused);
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
    private final LinearLayout root;
    private final LinearLayout header;
    private final TextView headTitle, headBy;
    private final ReadingView reading;
    private final FrameLayout framed;
    private final CompactTransport transport;
    private DaylightTheme theme;

    private String id = "", kind = "", from = "";
    private Phase phase = Phase.NONE;
    private TextModel model;
    private long[] starts;
    private TextTiming.Marks marks;
    private long marksFor = -1;
    private long lastPositionMs, lastDurationMs;
    private long openedAt = -1, soundAt = -1, shownAt = -1;
    private boolean shownNoted;
    private int retries;
    private int step;
    private final Runnable giveUp = this::onGiveUp;
    private final Runnable showLoading = this::loadingAfterGrace;

    TextStage(Activity a, Host host, CompactTransport.Host controls) {
        this.activity = a;
        this.host = host;
        this.prefs = a.getSharedPreferences(TextPrefs.PREFS, Context.MODE_PRIVATE);
        step = TextPrefs.step(prefs);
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

    ReadingView reading() { return reading; }

    CompactTransport transport() { return transport; }

    String id() { return id; }

    String kind() { return kind; }

    Phase phase() { return phase; }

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
        cancelTimers();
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
        retries = 0;
        openedAt = now;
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
        cancelTimers();
        id = "";
        kind = TextFields.kind(itemKind);
        phase = Phase.LOADING;
        model = null;
        starts = null;
        marks = null;
        marksFor = -1;
        transport.setHymn("hymn".equals(kind));
        transport.setProgress(0, 0, "", "");
        reading.setLoading(TextWords.LOADING);
        setHeader(title, by);
    }

    /** The screen is going: no timer may fire (a closed Now playing never says the text failed). */
    void release() {
        cancelTimers();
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
                draw(a.model, a.from, parseMs, now);
                return Show.TEXT;
            case NONE:
                cancelTimers();
                phase = Phase.NONE;
                model = null;
                from = a.from;
                if (a.routeMissing && !routeMissingSaid) {
                    routeMissingSaid = true;
                    host.note("text.route-missing");
                    Log.i(TAG, "text: home has no text route");
                }
                return Rules.onAnswer(false, fromTextStage, false);
            default:
                if (phase == Phase.FAILED) return null;   // the 10 s line is already up and said
                fail(a.why);
                return Rules.onAnswer(false, fromTextStage, true);
        }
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
        // already at the block for the current position, no glide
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
        noteShown();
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
        if (playing && soundAt < 0) soundAt = now;
        if (visible) place(positionMs, durationMs, playing);
    }

    private void place(long positionMs, long durationMs, boolean animate) {
        if (!hasText() || durationMs <= 0) return;
        if (marks == null || marksFor != durationMs) {
            starts = TextTiming.starts(model, durationMs, null);
            marks = TextTiming.marks(starts, durationMs);
            marksFor = durationMs;
        }
        reading.setPosition(marks, positionMs, animate);
    }

    /** Follow again ({@code why}: seek, …) when a text is drawn. */
    void follow(String why) {
        if (hasText()) reading.follow(why);
    }

    /**
     * text.shown, once per item, when the text is drawn: msAfterSound is how long after this
     * item's sound started (left out when the text came before the sound).
     */
    private void noteShown() {
        if (shownNoted || shownAt < 0 || model == null) return;
        shownNoted = true;
        String timing = model.source.name().toLowerCase(Locale.ROOT);
        if (soundAt >= 0) {
            host.note("text.shown", "kind", kind, "blocks", model.blocks.size(), "timing", timing,
                    "from", from, "msFromOpen", shownAt - openedAt, "msAfterSound", shownAt - soundAt);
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
