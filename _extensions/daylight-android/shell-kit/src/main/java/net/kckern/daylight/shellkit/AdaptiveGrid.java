package net.kckern.daylight.shellkit;

import android.content.Context;
import android.view.View;
import android.view.ViewGroup;

/**
 * Items in equal columns, as many as fit at a minimum item width (design system,
 * __docs/reference/android/design-system.md). The column count follows the grid's own measured
 * width, so the same grid is one column on a phone and four on the tablet, and changes when the
 * window does. A child added with {@link #addFullSpan} (a heading, a note) takes a whole row.
 *
 * <p>Rows are as tall as their tallest item, and every item in a row is stretched to that height
 * ({@link #equalRowHeights}), so boxed rows and tiles line up. Columns are laid right to left
 * under an RTL locale. Plain Views: one ViewGroup, no nested weights.
 */
public class AdaptiveGrid extends ViewGroup {
    private int minItemPx, maxColumns, gutterPx, rowGapPx;
    private boolean equalHeights = true;
    private int columns = 1;
    private GridMath.Cell[] cells = new GridMath.Cell[0];
    private int[] rowTops = new int[0], rowHeights = new int[0];

    /** A grid of items at least {@code minItemDp} wide, at most {@code maxColumns} across, with its window's gutter. */
    public AdaptiveGrid(Context context, int minItemDp, int maxColumns) {
        super(context);
        int gutter = WindowClass.of(context).gutterDp();
        this.minItemPx = px(minItemDp);
        this.maxColumns = Math.max(1, maxColumns);
        this.gutterPx = px(gutter);
        this.rowGapPx = px(gutter);
    }

    /** The space between columns. */
    public AdaptiveGrid gutter(int dp) { gutterPx = px(dp); requestLayout(); return this; }

    /** The space between rows. */
    public AdaptiveGrid rowGap(int dp) { rowGapPx = px(dp); requestLayout(); return this; }

    /** Whether each item is stretched to its row's height (default true). */
    public AdaptiveGrid equalRowHeights(boolean on) { equalHeights = on; requestLayout(); return this; }

    /** The column count from the last measure (1 before the first). */
    public int columns() { return columns; }

    /** Adds {@code child} as one item. */
    public AdaptiveGrid addItem(View child) { addView(child, new LayoutParams(false)); return this; }

    /** Adds {@code child} across every column (a section heading, a note, a banner). */
    public AdaptiveGrid addFullSpan(View child) { addView(child, new LayoutParams(true)); return this; }

    /** This grid's item count, full-span children included. */
    public int itemCount() { return getChildCount(); }

    private int px(int dp) { return Math.round(dp * getResources().getDisplayMetrics().density); }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int width = MeasureSpec.getSize(widthSpec);
        int avail = Math.max(0, width - getPaddingLeft() - getPaddingRight());
        columns = WindowClass.columns(avail, minItemPx, gutterPx, maxColumns);
        int colW = WindowClass.columnWidth(avail, columns, gutterPx);
        int count = getChildCount();
        java.util.List<View> shown = new java.util.ArrayList<>();
        for (int i = 0; i < count; i++) if (getChildAt(i).getVisibility() != GONE) shown.add(getChildAt(i));
        boolean[] full = new boolean[shown.size()];
        for (int i = 0; i < full.length; i++) full[i] = lp(shown.get(i)).fullSpan;
        cells = GridMath.plan(full, columns);
        int rows = GridMath.rows(cells);
        rowHeights = new int[rows];
        rowTops = new int[rows];
        for (int i = 0; i < shown.size(); i++) {
            View child = shown.get(i);
            LayoutParams p = lp(child);
            int w = full[i] ? avail : colW;
            int hSpec = p.height > 0 ? MeasureSpec.makeMeasureSpec(p.height, MeasureSpec.EXACTLY)
                    : MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED);
            child.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), hSpec);
            int h = child.getMeasuredHeight() + (full[i] ? p.topMargin + p.bottomMargin : 0);
            rowHeights[cells[i].row] = Math.max(rowHeights[cells[i].row], h);
        }
        if (equalHeights) {
            for (int i = 0; i < shown.size(); i++) {
                if (full[i]) continue;
                View child = shown.get(i);
                int rowH = rowHeights[cells[i].row];
                if (child.getMeasuredHeight() != rowH) {
                    child.measure(MeasureSpec.makeMeasureSpec(colW, MeasureSpec.EXACTLY),
                            MeasureSpec.makeMeasureSpec(rowH, MeasureSpec.EXACTLY));
                }
            }
        }
        int y = getPaddingTop();
        for (int r = 0; r < rows; r++) {
            rowTops[r] = y;
            y += rowHeights[r];
            if (r < rows - 1) y += rowGapAfter(r, full);
        }
        y += getPaddingBottom();
        setMeasuredDimension(width, resolveSize(y, heightSpec));
    }

    /** No gap under a full-span row (a heading sits on its items; its own margins space it). */
    private int rowGapAfter(int row, boolean[] full) {
        for (int i = 0; i < cells.length; i++) if (cells[i].row == row) return full[i] ? 0 : rowGapPx;
        return rowGapPx;
    }

    @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
        int width = r - l;
        int avail = Math.max(0, width - getPaddingLeft() - getPaddingRight());
        int colW = WindowClass.columnWidth(avail, columns, gutterPx);
        boolean rtl = getLayoutDirection() == LAYOUT_DIRECTION_RTL;
        int k = 0;
        for (int i = 0; i < getChildCount(); i++) {
            View child = getChildAt(i);
            if (child.getVisibility() == GONE) continue;
            if (k >= cells.length) break;
            GridMath.Cell cell = cells[k++];
            int top = rowTops[cell.row];
            if (cell.fullSpan) {
                top += lp(child).topMargin;
                child.layout(getPaddingLeft(), top, getPaddingLeft() + child.getMeasuredWidth(), top + child.getMeasuredHeight());
                continue;
            }
            int x = GridMath.columnStart(cell.column, colW, gutterPx);
            int left = rtl ? width - getPaddingRight() - x - colW : getPaddingLeft() + x;
            child.layout(left, top, left + child.getMeasuredWidth(), top + child.getMeasuredHeight());
        }
    }

    private static LayoutParams lp(View v) {
        ViewGroup.LayoutParams p = v.getLayoutParams();
        return p instanceof LayoutParams ? (LayoutParams) p : new LayoutParams(false);
    }

    @Override protected boolean checkLayoutParams(ViewGroup.LayoutParams p) { return p instanceof LayoutParams; }
    @Override protected ViewGroup.LayoutParams generateDefaultLayoutParams() { return new LayoutParams(false); }
    @Override protected ViewGroup.LayoutParams generateLayoutParams(ViewGroup.LayoutParams p) {
        LayoutParams out = new LayoutParams(false);
        if (p instanceof MarginLayoutParams) {
            out.topMargin = ((MarginLayoutParams) p).topMargin;
            out.bottomMargin = ((MarginLayoutParams) p).bottomMargin;
        }
        if (p.height > 0) out.height = p.height;
        return out;
    }

    /** An item's place in the grid: one column, or the whole row. Top and bottom margins count for a full-span child. */
    public static class LayoutParams extends MarginLayoutParams {
        public final boolean fullSpan;
        public LayoutParams(boolean fullSpan) {
            super(MATCH_PARENT, WRAP_CONTENT);
            this.fullSpan = fullSpan;
        }
    }
}
