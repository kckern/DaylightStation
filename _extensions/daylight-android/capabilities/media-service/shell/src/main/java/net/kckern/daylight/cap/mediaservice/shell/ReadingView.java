package net.kckern.daylight.cap.mediaservice.shell;

import android.content.Context;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.Layout;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.LeadingMarginSpan;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewParent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.CoverColor;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.MaxWidthFrame;
import net.kckern.daylight.shellkit.UiTelemetry;
import net.kckern.daylight.shellkit.WindowClass;

/**
 * The text column of the text stage (spec 5.1, 5.3, 5.4, 5.10): every block of a
 * {@link TextModel} in reading order, no wider than {@link WindowClass#READABLE_MAX_DP} and
 * centred, on the theme's surface. The block being read is marked, not spotlit (D3): an accent
 * bar in the margin and its number in the accent, nothing bold, nothing dimmed. The view follows
 * the mark until a hand scroll holds it (D4, no timer); the chip, a hand scroll that brings the
 * mark's top back, or {@link #follow} lets it follow again.
 *
 * The chip floats over the text: the host adds {@link #framed()} (this view with the chip), not
 * this view on its own. Decisions live in {@link ReadingLayout} and {@link FollowScroll}; this
 * class only builds views and passes events. Never logs words or titles.
 */
final class ReadingView extends ScrollView {
    interface Listener {
        /** A tap on a timed block (not within {@link FollowScroll#TAP_QUIET_MS} of a scroll), or TalkBack's "Play from here". */
        void onBlockTap(int block);
        /** A press and hold on a timed block: the hold sheet, anchored to {@code anchor}. */
        void onBlockHold(int block, View anchor);
        /** Following changed: {@code how} is scroll, chip, scrolled-back, item or the caller's why; {@code heldMs} how long it was held (0 when a hold began). */
        void onFollowChanged(boolean following, String how, long heldMs);
        /** TalkBack's "The reading is here" on a timed block (sighted people reach it through the hold sheet). */
        void onReadingHere(int block);
    }

    private static final String TAG = "Daylight-Media";
    /** No scroll change for this long: the scroll has come to rest. */
    private static final long IDLE_MS = 100;

    private enum Pending { NONE, FOLLOW, KEEP, RESTORE }

    private final FollowScroll follow = new FollowScroll(FollowScroll.Hold.UNTIL_BACK);
    private final ReadingLayout.Hand hand = new ReadingLayout.Hand(follow);
    private final LinearLayout column;
    private final TextView chip;
    private final int slop;
    private final Runnable idle = () -> {
        if (hand.idle(SystemClock.elapsedRealtime())) {
            place(true, true);   // a hand scroll brought the mark back and has come to rest
            updateChip();
        }
    };
    private FrameLayout framed;

    private DaylightTheme theme;
    private int cover = CoverColor.NONE;
    private int accent;
    private Listener listener;

    private TextModel model;
    private int step = TextPrefs.DEFAULT_STEP;
    private View[] rows = new View[0];
    private View[] bars = new View[0];
    private TextView[] numbers = new TextView[0];
    private TextView[] bodies = new TextView[0];
    private ReadingLayout.Joined[] joined = new ReadingLayout.Joined[0];
    private int markFirst = -1, markLast = -1;
    private float markFraction;

    private Pending pending = Pending.NONE;
    private int keepBlock = -1, keepOffset;
    private ReadingLayout.Anchor restoreTo = ReadingLayout.Anchor.TOP;
    private float downY, lastY;
    /** The chip last shown, so a scroll tick that changes nothing touches no view. */
    private FollowScroll.Chip shownChip = FollowScroll.Chip.NONE;

    ReadingView(Context context) {
        super(context);
        setVerticalScrollBarEnabled(false);
        setFillViewport(true);
        slop = ViewConfiguration.get(context).getScaledTouchSlop();
        column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(0, dp(16), 0, dp(24));
        addView(MaxWidthFrame.centred(context, column, WindowClass.READABLE_MAX_DP), new LayoutParams(-1, -2));

        chip = new TextView(context);
        chip.setGravity(Gravity.CENTER);
        chip.setMinHeight(dp(48));
        chip.setPadding(dp(20), 0, dp(20), 0);
        chip.setElevation(dp(4));
        chip.setContentDescription(TextWords.BACK_TO_READING);
        chip.setVisibility(GONE);
        chip.setOnClickListener(v -> follow("chip"));
        UiTelemetry.tag(chip, "text.chip");
    }

    /** This view with the chip floating at the bottom of it: what the host adds to its stage. */
    FrameLayout framed() {
        if (framed == null) {
            framed = new FrameLayout(getContext());
            framed.addView(this, new FrameLayout.LayoutParams(-1, -1));
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
            lp.bottomMargin = dp(16);
            framed.addView(chip, lp);
        }
        return framed;
    }

    void setListener(Listener l) { listener = l; }

    void setTheme(DaylightTheme t) {
        theme = t;
        if (t == null) return;
        setBackgroundColor(t.surface);
        accent = cover == CoverColor.NONE ? t.primary : t.withAccent(cover).primary;
        t.style(chip, DaylightTheme.Type.LABEL, t.ink, true);
        chip.setBackground(t.pressable(t.round(t.surfaceContainerHigh, DaylightTheme.Radius.LARGE)));
        restyle();
    }

    /** The cover's color ({@link CoverColor}), {@link CoverColor#NONE} for the theme's own accent. */
    void setAccent(int coverColor) {
        cover = coverColor;
        if (theme != null) setTheme(theme);
    }

    TextModel model() { return model; }

    boolean following() { return follow.following(SystemClock.elapsedRealtime()); }

    /** A new text: every block drawn at {@code step}, nothing marked, following, at the top. */
    void setText(TextModel m, int step) {
        model = m;
        this.step = TextPrefs.validStep(step) ? step : TextPrefs.DEFAULT_STEP;
        markFirst = markLast = -1;
        markFraction = 0f;
        build();
        resumeFollowing("item");
        pending = Pending.NONE;
        scrollTo(0, 0);
        updateChip();
        Log.d(TAG, "reading.text kind=" + (m == null ? "" : m.kind) + " blocks=" + rows.length);
    }

    /** The text is being asked for: one line saying so, in the text's own place. */
    void setLoading(String words) {
        clear();
        TextView line = new TextView(getContext());
        line.setText(words);
        line.setPadding(0, dp(8), 0, dp(8));
        if (theme != null) theme.style(line, DaylightTheme.Type.TITLE, theme.inkMuted, false);
        column.addView(line, new LinearLayout.LayoutParams(-1, -2));
        scrollTo(0, 0);
    }

    /** The text did not load: the words and one text button, Try again. */
    void setFailed(Runnable tryAgain) {
        setLoading(TextWords.FAILED);
        TextView again = Buttons.text(getContext(), TextWords.TRY_AGAIN);
        again.setOnClickListener(v -> { if (tryAgain != null) tryAgain.run(); });
        UiTelemetry.tag(again, "text.try_again");
        column.addView(again, new LinearLayout.LayoutParams(-2, -2));
    }

    /**
     * Marks the blocks {@link TextTiming.Marks} names at {@code positionMs}; the convenience form
     * of {@link #setMark}. A hymn's in-stanza position comes from the same fraction (spec 4.3).
     */
    void setPosition(TextTiming.Marks marks, long positionMs, boolean animate) {
        if (marks == null) { setMark(-1, -1, 0f, animate); return; }
        int last = marks.indexAt(positionMs);
        setMark(marks.firstOf(last), last, last < 0 ? 0f : marks.fractionThrough(last, positionMs), animate);
    }

    /**
     * Marks blocks {@code first}..{@code last} ({@code last} -1: nothing, as in the lead-in) and,
     * while following, keeps them a third of the way down: a glide when the mark moves to another
     * block, small steps within a block taller than half the view.
     */
    void setMark(int first, int last, float fraction, boolean animate) {
        if (model == null) return;
        if (last < 0 || last >= rows.length) first = last = -1;
        else if (first < 0 || first > last) first = last;
        boolean changed = first != markFirst || last != markLast;
        if (changed) {
            paint(markFirst, markLast, false);
            paint(first, last, true);
        }
        markFirst = first;
        markLast = last;
        markFraction = fraction;
        if (!canPlaceNow()) {
            // the jump happens in onLayout, with the rows' real tops and no glide
            if (pending == Pending.NONE) pending = Pending.FOLLOW;
            return;
        }
        // the tick never moves the view under a hand scroll; the idle check places it at rest
        if (!hand.inMotion()) place(changed, animate);
        updateChip();
    }

    /** Follow again ({@code why}: seek, skip, block, …) and glide to the mark. */
    void follow(String why) {
        resumeFollowing(why);
        if (!canPlaceNow()) {
            if (pending == Pending.NONE) pending = Pending.FOLLOW;
            return;
        }
        place(true, true);
        updateChip();
    }

    /** How long a block found by search stays washed in the accent (spec 10.3). */
    static final long WASH_MS = 1_500;

    /**
     * The block's background washed in the accent for {@link #WASH_MS} (a verse or paragraph
     * opened from search, spec 10.3), then back to its own. Nothing for a block not drawn.
     */
    void wash(int block) {
        if (theme == null || model == null || block < 0 || block >= rows.length || rows[block] == null) return;
        final View row = rows[block];
        final TextModel washed = model;
        row.setBackground(theme.round((accent & 0x00FFFFFF) | 0x33000000, dp(4)));
        row.postDelayed(() -> {
            // A newer text (another item) rebuilt the rows: this row is gone with it.
            if (model == washed && theme != null) row.setBackground(theme.pressable(null));
        }, WASH_MS);
    }

    /** Held again without a touch (the place a recreate kept, where the reader had scrolled away); no telemetry. */
    void holdAgain() {
        follow.userScrolled(SystemClock.elapsedRealtime());
        updateChip();
    }

    /** {@link ReadingLayout#canPlace} for this view now. */
    private boolean canPlaceNow() {
        View content = getChildCount() > 0 ? getChildAt(0) : null;
        int last = rows.length == 0 ? 0 : rows[rows.length - 1].getHeight();
        return ReadingLayout.canPlace(isLaidOut(), getHeight(), content == null || content.isLayoutRequested(), rows.length, last);
    }

    /** The first block in view and how far into it, for a restore after rotation. */
    ReadingLayout.Anchor anchor() {
        if (model == null || rows.length == 0) return ReadingLayout.Anchor.TOP;
        int[] tops = new int[rows.length], heights = new int[rows.length];
        for (int i = 0; i < rows.length; i++) { tops[i] = topOf(rows[i]); heights[i] = rows[i].getHeight(); }
        return ReadingLayout.anchorAt(tops, heights, getScrollY());
    }

    /** Back to {@code a} after the next layout (by block, not pixel); a following view goes to the mark instead. */
    void restore(ReadingLayout.Anchor a) {
        restoreTo = a == null ? ReadingLayout.Anchor.TOP : a;
        pending = Pending.RESTORE;
        requestLayout();
    }

    /** A new text size; the marked block (or the first in view) stays where it is on the screen. */
    void setStep(int s) {
        int next = TextPrefs.validStep(s) ? s : TextPrefs.DEFAULT_STEP;
        if (next == step) return;
        step = next;
        if (model == null || rows.length == 0) return;
        if (markLast >= 0) {
            keepBlock = markFirst;
            keepOffset = topOf(rows[markFirst]) - getScrollY();
            pending = Pending.KEEP;
        } else {
            restoreTo = anchor();
            pending = Pending.RESTORE;
        }
        restyle();
        requestLayout();
    }

    // ---- building ----

    private void clear() {
        model = null;
        rows = new View[0];
        bars = new View[0];
        numbers = new TextView[0];
        bodies = new TextView[0];
        joined = new ReadingLayout.Joined[0];
        markFirst = markLast = -1;
        pending = Pending.NONE;
        column.removeAllViews();
        shownChip = FollowScroll.Chip.NONE;
        chip.setVisibility(GONE);
    }

    private void build() {
        TextModel m = model;
        clear();
        model = m;
        if (m == null) return;
        int n = m.blocks.size();
        rows = new View[n];
        bars = new View[n];
        numbers = new TextView[n];
        bodies = new TextView[n];
        joined = new ReadingLayout.Joined[n];
        Context c = getContext();
        for (int i = 0; i < n; i++) {
            TextModel.Block b = m.blocks.get(i);
            View row;
            if (b.timed()) {
                LinearLayout line = new LinearLayout(c);
                line.setOrientation(LinearLayout.HORIZONTAL);   // baseline-aligned: the number sits on the first line
                View bar = new View(c);
                bar.setVisibility(INVISIBLE);
                LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(dp(4), -1);
                barLp.setMarginEnd(dp(8));
                line.addView(bar, barLp);
                TextView number = new TextView(c);
                number.setGravity(Gravity.END);
                number.setText(ReadingLayout.numbered(m.kind, b.type) ? b.n : "");
                number.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
                line.addView(number, new LinearLayout.LayoutParams(0, -2));
                TextView body = new TextView(c);
                body.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
                line.addView(body, new LinearLayout.LayoutParams(0, -2, 1f));
                joined[i] = ReadingLayout.join(b.lines);
                bars[i] = bar;
                numbers[i] = number;
                bodies[i] = body;
                row = line;
                wire(row, i);
            } else {
                TextView words = new TextView(c);
                words.setText(b.text);
                row = words;
            }
            row.setContentDescription(ReadingLayout.description(m, i, false));
            UiTelemetry.tag(row, "text.block");
            rows[i] = row;
            column.addView(row, new LinearLayout.LayoutParams(-1, -2));
        }
        restyle();
    }

    private void wire(View row, int i) {
        row.setOnClickListener(v -> {
            if (!follow.tapAllowed(SystemClock.elapsedRealtime())) return;
            if (listener != null) listener.onBlockTap(i);
        });
        row.setOnLongClickListener(v -> {
            if (listener != null) listener.onBlockHold(i, v);
            return listener != null;
        });
        row.setAccessibilityDelegate(new AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.addAction(new AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, TextWords.PLAY_FROM_HERE));
                info.addAction(new AccessibilityNodeInfo.AccessibilityAction(R.id.daylight_text_reading_here, TextWords.READING_IS_HERE));
            }

            @Override public boolean performAccessibilityAction(View host, int action, Bundle args) {
                if (action == AccessibilityNodeInfo.ACTION_CLICK) {
                    if (listener != null) listener.onBlockTap(i);
                    return true;
                }
                if (action == R.id.daylight_text_reading_here) {
                    if (listener != null) listener.onReadingHere(i);
                    return true;
                }
                return super.performAccessibilityAction(host, action, args);
            }
        });
    }

    /** Sizes, faces, colors, gutter and hanging indents for the current theme and step. */
    private void restyle() {
        if (theme == null || model == null) return;
        int bodySp = TextPrefs.bodySp(step);
        float bodyPx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, bodySp, getResources().getDisplayMetrics());
        int numberSp = ReadingLayout.numberSp(bodySp);
        Typeface face = ReadingLayout.serif(model.kind) ? Typeface.SERIF : theme.face(false);
        String widest = ReadingLayout.widestNumber(model);
        int gutter = 0;
        TextView probe = new TextView(getContext());
        probe.setTypeface(theme.face(false));
        probe.setTextSize(TypedValue.COMPLEX_UNIT_SP, numberSp);
        if (!widest.isEmpty()) gutter = (int) Math.ceil(probe.getPaint().measureText(widest)) + dp(6);
        int textStart = dp(4) + dp(8) + gutter;

        for (int i = 0; i < rows.length; i++) {
            TextModel.Block b = model.blocks.get(i);
            if (b.timed()) {
                TextView number = numbers[i];
                number.setTypeface(theme.face(false));
                number.setTextSize(TypedValue.COMPLEX_UNIT_SP, numberSp);
                number.setPaddingRelative(0, 0, gutter > 0 ? dp(6) : 0, 0);
                LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) number.getLayoutParams();
                lp.width = gutter;
                number.setLayoutParams(lp);

                TextView body = bodies[i];
                body.setTypeface(face);
                body.setTextSize(TypedValue.COMPLEX_UNIT_SP, bodySp);
                body.setLineSpacing(0, TextPrefs.LINE_HEIGHT);
                body.setTextColor(theme.ink);
                body.setText(ReadingLayout.hangs(model.kind, b) ? hanging(joined[i], ReadingLayout.hangPx(bodyPx)) : joined[i].text);
                int gap = "verse".equals(b.type) ? dp(4) : dp(10);
                rows[i].setPadding(0, gap, 0, gap);
                rows[i].setBackground(theme.pressable(null));
                boolean on = ReadingLayout.marked(i, markFirst, markLast);
                bars[i].setBackground(theme.round(accent, dp(2)));
                bars[i].setVisibility(on ? VISIBLE : INVISIBLE);
                number.setTextColor(on ? accent : theme.inkMuted);
            } else {
                TextView words = (TextView) rows[i];
                if (b.heading()) {
                    theme.style(words, DaylightTheme.Type.TITLE, theme.ink, true);
                    words.setPaddingRelative(textStart, dp(16), 0, dp(8));
                } else {
                    theme.style(words, ReadingLayout.captionNote(b.role) ? DaylightTheme.Type.CAPTION : DaylightTheme.Type.BODY,
                            theme.inkMuted, false);
                    words.setPaddingRelative(textStart, dp(6), 0, dp(6));
                }
            }
        }
    }

    /** Each line a paragraph whose wrapped continuation hangs {@code hangPx} in. */
    private static CharSequence hanging(ReadingLayout.Joined j, int hangPx) {
        SpannableString s = new SpannableString(j.text);
        for (int k = 0; k < j.starts.length; k++) {
            int end = k + 1 < j.starts.length ? j.ends[k] + 1 : j.text.length();
            s.setSpan(new LeadingMarginSpan.Standard(0, hangPx), j.starts[k], end, Spanned.SPAN_PARAGRAPH);
        }
        return s;
    }

    /** Turns the mark on or off for blocks {@code first}..{@code last}: bar, number color, description. */
    private void paint(int first, int last, boolean on) {
        if (theme == null || model == null || last < 0) return;
        for (int i = Math.max(0, first); i <= last && i < rows.length; i++) {
            if (bars[i] == null) continue;
            bars[i].setBackground(theme.round(accent, dp(2)));
            bars[i].setVisibility(on ? VISIBLE : INVISIBLE);
            numbers[i].setTextColor(on ? accent : theme.inkMuted);
            rows[i].setContentDescription(ReadingLayout.description(model, i, on));
        }
    }

    // ---- following ----

    private void resumeFollowing(String why) {
        long held = follow.resume(why, SystemClock.elapsedRealtime());
        hand.resumed();
        if (held >= 0 && listener != null) listener.onFollowChanged(true, why, held);
    }

    /** Moves the view to the mark when following ({@link ReadingLayout#move}). */
    private void place(boolean changed, boolean animate) {
        if (model == null || getHeight() == 0) return;
        int viewH = getHeight();
        int target;
        boolean tall = false;
        if (markLast < 0) {
            target = 0;
        } else {
            int top = topOf(rows[markFirst]);
            int height = topOf(rows[markLast]) + rows[markLast].getHeight() - top;
            tall = height > viewH / 2;
            target = FollowScroll.targetY(top, height, viewH, inBlock(top, height));
        }
        target = Math.min(target, maxScroll());
        ReadingLayout.Move move = ReadingLayout.move(following(), changed, animate, tall, getScrollY(), target);
        if (move == ReadingLayout.Move.GLIDE) smoothScrollTo(0, target);
        else if (move == ReadingLayout.Move.JUMP) scrollTo(0, target);
    }

    /** How far into the marked block the reading is: a hymn by its lines (equal shares), else by time. */
    private float inBlock(int top, int height) {
        if (!model.hymn() || markFirst != markLast || height <= 0) return markFraction;
        TextView body = bodies[markLast];
        ReadingLayout.Joined j = joined[markLast];
        Layout layout = body == null ? null : body.getLayout();
        if (layout == null || j == null || j.starts.length == 0) return markFraction;
        int line = ReadingLayout.lineOf(markFraction, j.starts.length);
        int y = topOf(body) - top + body.getPaddingTop() + layout.getLineTop(layout.getLineForOffset(j.starts[line]));
        return Math.max(0f, Math.min(1f, (float) y / height));
    }

    private void updateChip() {
        FollowScroll.Chip c = FollowScroll.Chip.NONE;
        if (model != null && markLast >= 0 && getHeight() > 0) {
            c = FollowScroll.chip(following(), topOf(rows[markFirst]), getScrollY(), getHeight());
        }
        if (c == shownChip) return;
        shownChip = c;
        String words = TextWords.chip(c);
        if (words == null) {
            chip.setVisibility(GONE);
        } else {
            chip.setText(words);
            chip.setVisibility(VISIBLE);
        }
    }

    @Override public boolean dispatchTouchEvent(MotionEvent e) {
        long now = SystemClock.elapsedRealtime();
        lastY = e.getY();
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                downY = e.getY();
                hand.down(now);
                break;
            case MotionEvent.ACTION_MOVE:
                if (!hand.dragging() && Math.abs(e.getY() - downY) > slop) {
                    if (hand.dragged(now) && listener != null) listener.onFollowChanged(false, "scroll", 0);
                    updateChip();
                }
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                hand.up(now);
                removeCallbacks(idle);
                postDelayed(idle, IDLE_MS);
                break;
            default:
                break;
        }
        return super.dispatchTouchEvent(e);
    }

    @Override protected void onScrollChanged(int l, int t, int oldl, int oldt) {
        super.onScrollChanged(l, t, oldl, oldt);
        removeCallbacks(idle);
        postDelayed(idle, IDLE_MS);
        if (model != null && markLast >= 0) {
            long now = SystemClock.elapsedRealtime();
            long held = hand.scrolled(FollowScroll.topInView(topOf(rows[markFirst]), t, getHeight()), now);
            if (held >= 0) {
                // following again; the drag starts over from here, and the view goes to the mark
                // only when this scroll is at rest (the idle check), never against the finger or fling
                downY = lastY;
                if (listener != null) listener.onFollowChanged(true, "scrolled-back", held);
            }
        }
        updateChip();
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        // room below the last block so it can sit a third of the way down, set before measuring
        int bottom = Math.max(dp(24), MeasureSpec.getSize(heightSpec) / 2);
        if (column.getPaddingBottom() != bottom) {
            column.setPadding(column.getPaddingLeft(), column.getPaddingTop(), column.getPaddingRight(), bottom);
        }
        super.onMeasure(widthSpec, heightSpec);
    }

    @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        if (h != oldH && pending == Pending.NONE && markLast >= 0) pending = Pending.FOLLOW;
    }

    @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
        super.onLayout(changed, l, t, r, b);
        Pending p = pending;
        if (p == Pending.NONE) return;
        if (model == null || rows.length == 0) { pending = Pending.NONE; return; }
        // not measured yet: keep the work for a layout with a real height
        if (getHeight() == 0 || getChildCount() == 0 || getChildAt(0).getHeight() == 0) return;
        if (rows[rows.length - 1].getHeight() == 0) return;
        pending = Pending.NONE;
        switch (p) {
            case KEEP:
                if (keepBlock >= 0 && keepBlock < rows.length) {
                    scrollTo(0, Math.min(maxScroll(), ReadingLayout.keepOnScreen(topOf(rows[keepBlock]), keepOffset)));
                }
                break;
            case RESTORE:
                if (following() && markLast >= 0) {
                    place(true, false);
                } else {
                    int[] tops = new int[rows.length], heights = new int[rows.length];
                    for (int i = 0; i < rows.length; i++) { tops[i] = topOf(rows[i]); heights[i] = rows[i].getHeight(); }
                    scrollTo(0, Math.min(maxScroll(), ReadingLayout.scrollFor(restoreTo, tops, heights)));
                }
                break;
            case FOLLOW:
                place(true, false);
                break;
            default:
                return;
        }
        updateChip();
    }

    @Override protected void onDetachedFromWindow() {
        removeCallbacks(idle);
        super.onDetachedFromWindow();
    }

    // ---- geometry ----

    /** {@code v}'s top in this view's scrolled content. */
    private int topOf(View v) {
        int y = 0;
        View at = v;
        while (at != null && at != this) {
            y += at.getTop();
            ViewParent p = at.getParent();
            at = p instanceof View ? (View) p : null;
        }
        return y;
    }

    private int maxScroll() {
        View content = getChildCount() > 0 ? getChildAt(0) : null;
        if (content == null) return 0;
        return Math.max(0, content.getHeight() - (getHeight() - getPaddingTop() - getPaddingBottom()));
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
