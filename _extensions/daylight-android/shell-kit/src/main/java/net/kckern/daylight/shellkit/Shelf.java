package net.kckern.daylight.shellkit;

import android.content.Context;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * A titled horizontal row of same-width items that settles on an item after a swipe, with an
 * optional action at the end of the title ("Show all"): M3's multi-browse carousel in plain
 * Views. {@link #expand} lays the same items out as an {@link AdaptiveGrid} under the same
 * title, for a "Show all" that opens in place.
 *
 * <p>Placed edge to edge ({@link #edgeToEdge}), items scroll to the screen's edge while the
 * first one still lines up with the page's content.
 */
public final class Shelf extends LinearLayout {
    private final DaylightTheme t;
    private final LinearLayout header;
    private final TextView title;
    private TextView action;
    private final SnapRow scroller;
    private final LinearLayout row;
    private AdaptiveGrid grid;
    private final List<View> items = new ArrayList<>();
    private int itemPx, gutterPx, bleedPx;
    private boolean expanded;

    public Shelf(Context context, DaylightTheme theme, String titleText) {
        super(context);
        t = theme;
        setOrientation(VERTICAL);
        WindowClass wc = WindowClass.of(context);
        gutterPx = dp(wc.gutterDp());
        header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setMinimumHeight(dp(48));
        title = t.text(context, titleText, DaylightTheme.Type.TITLE, t.ink, false);
        if (android.os.Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        header.addView(title, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1));
        addView(header, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
        scroller = new SnapRow(context);
        scroller.setHorizontalScrollBarEnabled(false);
        scroller.setClipToPadding(false);
        scroller.setOverScrollMode(OVER_SCROLL_NEVER);
        row = new LinearLayout(context);
        row.setOrientation(HORIZONTAL);
        scroller.addView(row, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        addView(scroller, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
    }

    /** The title's view (a caller may add a view before or after it in {@link #header}). */
    public TextView titleView() { return title; }

    public LinearLayout header() { return header; }

    /** The action at the end of the title ("Show all 8"); null hides it. */
    public Shelf action(String label, String telemetryTag, Runnable click) {
        if (action != null) { header.removeView(action); action = null; }
        if (label == null) return this;
        action = t.text(getContext(), label, DaylightTheme.Type.LABEL, t.primary, true);
        action.setGravity(Gravity.CENTER);
        action.setMinHeight(dp(48));
        action.setPadding(dp(Space.M), 0, dp(Space.M), 0);
        action.setBackground(t.pressable(t.round(0x00000000, DaylightTheme.Radius.LARGE)));
        action.setOnClickListener(v -> click.run());
        if (telemetryTag != null) UiTelemetry.tag(action, telemetryTag);
        header.addView(action);
        return this;
    }

    /**
     * For a shelf placed edge to edge (its parent gives it the page's full width): the title,
     * the row and the grid are inset by the page's side margin {@code marginDp}, so the first
     * item lines up with the page while the row scrolls to the screen's edge.
     */
    public Shelf edgeToEdge(int marginDp) {
        bleedPx = dp(marginDp);
        // The action's own 12 dp padding sits in the margin, so its words end at the page's edge.
        header.setPaddingRelative(bleedPx, 0, Math.max(0, bleedPx - dp(Space.M)), 0);
        scroller.setPaddingRelative(bleedPx, 0, bleedPx, 0);
        if (grid != null) grid.setPaddingRelative(bleedPx, 0, bleedPx, 0);
        return this;
    }

    /** The page margin this shelf insets its content by (0 unless {@link #edgeToEdge}). */
    public int insetPx() { return bleedPx; }

    /** The items, each {@code itemDp} wide in the row. */
    public Shelf items(List<View> views, int itemDp) {
        itemPx = dp(itemDp);
        items.clear();
        items.addAll(views);
        layoutItems();
        return this;
    }

    /** All items in a grid under the title (true), or the swiping row (false). */
    public Shelf expand(boolean on) {
        expanded = on;
        layoutItems();
        return this;
    }

    public boolean expanded() { return expanded; }

    /** How many items the row shows whole at {@code availableDp} wide (for whether "Show all" adds anything). */
    public static int fits(int availableDp, int itemDp, int gutterDp) {
        return WindowClass.columns(availableDp, itemDp, gutterDp, Integer.MAX_VALUE);
    }

    private void layoutItems() {
        row.removeAllViews();
        if (grid != null) { grid.removeAllViews(); removeView(grid); grid = null; }
        for (View v : items) if (v.getParent() instanceof ViewGroup) ((ViewGroup) v.getParent()).removeView(v);
        if (expanded) {
            scroller.setVisibility(GONE);
            grid = new AdaptiveGrid(getContext(), Math.round(itemPx / getResources().getDisplayMetrics().density), 8);
            grid.setPaddingRelative(bleedPx, 0, bleedPx, 0);
            for (View v : items) grid.addItem(v);
            addView(grid, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
            return;
        }
        scroller.setVisibility(VISIBLE);
        for (int i = 0; i < items.size(); i++) {
            LayoutParams lp = new LayoutParams(itemPx, LayoutParams.WRAP_CONTENT);
            if (i < items.size() - 1) lp.setMarginEnd(gutterPx);
            row.addView(items.get(i), lp);
        }
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    /** The row: a swipe or a fling settles with an item's start at the row's padding. */
    private final class SnapRow extends HorizontalScrollView {
        private boolean flung;

        SnapRow(Context c) { super(c); }

        @Override public boolean onTouchEvent(MotionEvent e) {
            int a = e.getActionMasked();
            if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) flung = false;
            boolean handled = super.onTouchEvent(e);
            if ((a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) && !flung) settle(0);
            return handled;
        }

        @Override public void fling(int velocityX) {
            flung = true;
            settle(velocityX);
        }

        private void settle(int velocityX) {
            int step = itemPx + gutterPx;
            if (step <= 0) return;
            int target = snapIndex(getScrollX(), step, velocityX, items.size());
            smoothScrollTo(target * step, 0);
        }
    }

    /**
     * The item a row scrolled to {@code scrollX} settles on: the nearest when it is let go, the
     * next or previous on a fling (more than one on a hard fling), never past the last.
     */
    public static int snapIndex(int scrollX, int step, int velocityX, int count) {
        if (count <= 0 || step <= 0) return 0;
        float at = scrollX / (float) step;
        int index;
        if (velocityX == 0) index = Math.round(at);
        else {
            int extra = Math.max(0, Math.abs(velocityX) / 6000);
            index = velocityX > 0 ? (int) Math.floor(at) + 1 + extra : (int) Math.ceil(at) - 1 - extra;
        }
        return Math.max(0, Math.min(count - 1, index));
    }
}
