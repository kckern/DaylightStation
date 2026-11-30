package net.kckern.daylight.shellkit;

import android.content.Context;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * Groups of tiles under their headings (the Games tab: one group per console), in the columns an
 * {@link AdaptiveGrid} would use. A group with at least a row of tiles keeps its own rows; the
 * smaller ones share rows at the end, packed by {@link ShelfMath}, each under its own heading over
 * its own columns. The packing runs at every measure, so it follows the window (a rotated tablet
 * repacks). A shared heading may take two lines; a group takes another column only when a word of
 * its heading is wider than its tiles; the headings of a shared row sit on their tiles and a thin
 * line parts its groups. Tiles in a row are stretched to the row's height.
 */
public class SystemShelf extends ViewGroup {
    private final int minItemPx, maxColumns;
    private int gutterPx, rowGapPx;
    private final List<View> headings = new ArrayList<>();
    private final List<List<View>> tiles = new ArrayList<>();
    private final List<Integer> shapes = new ArrayList<>();
    private int columns = 1;
    private final java.util.Map<View, int[]> at = new java.util.HashMap<>();
    /** Lines between the groups of a shared row: x, top, bottom (from the last measure). */
    private final List<int[]> dividers = new ArrayList<>();
    private final android.graphics.Paint dividerPaint = new android.graphics.Paint();

    /** Tiles at least {@code minItemDp} wide, at most {@code maxColumns} across. */
    public SystemShelf(Context context, int minItemDp, int maxColumns) {
        super(context);
        this.minItemPx = px(minItemDp);
        this.maxColumns = Math.max(1, maxColumns);
        this.gutterPx = px(WindowClass.of(context).gutterDp());
        this.rowGapPx = gutterPx;
        dividerPaint.setStrokeWidth(Math.max(1, px(1)));
        dividerPaint.setColor(0x33808080);
        setWillNotDraw(false);
    }

    /** The colour of the line between groups that share a row. */
    public SystemShelf divider(int color) { dividerPaint.setColor(color); invalidate(); return this; }

    @Override protected void dispatchDraw(android.graphics.Canvas canvas) {
        super.dispatchDraw(canvas);
        boolean rtl = getLayoutDirection() == LAYOUT_DIRECTION_RTL;
        for (int[] d : dividers) {
            float x = rtl ? getWidth() - getPaddingRight() - d[0] : getPaddingLeft() + d[0];
            canvas.drawLine(x, d[1] + px(16), x, d[2], dividerPaint);
        }
    }

    /** The space between columns. */
    public SystemShelf gutter(int dp) { gutterPx = px(dp); requestLayout(); return this; }

    /** The space between rows of tiles. */
    public SystemShelf rowGap(int dp) { rowGapPx = px(dp); requestLayout(); return this; }

    /** The column count from the last measure (1 before the first). */
    public int columns() { return columns; }

    /** One group: its heading, its tiles in order, and its box shape ({@link ShelfMath#shape}). */
    public SystemShelf addGroup(View heading, List<View> groupTiles, int shape) {
        headings.add(heading);
        tiles.add(new ArrayList<>(groupTiles));
        shapes.add(shape);
        addView(heading);
        for (View v : groupTiles) addView(v);
        return this;
    }

    private int px(int dp) { return Math.round(dp * getResources().getDisplayMetrics().density); }

    /** Columns the longest word of a heading needs, so a name is never cut inside a word. */
    private int wordColumns(View heading, int colW) {
        if (!(heading instanceof TextView)) return 1;
        TextView tv = (TextView) heading;
        float widest = 0;
        for (String word : tv.getText().toString().split("\\s+")) widest = Math.max(widest, tv.getPaint().measureText(word));
        int need = (int) Math.ceil(widest) + tv.getTotalPaddingLeft() + tv.getTotalPaddingRight();
        return Math.max(1, (int) Math.ceil((need + gutterPx) / (double) (colW + gutterPx)));
    }

    private int spanWidth(int span, int colW) { return span * colW + (span - 1) * gutterPx; }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int width = MeasureSpec.getSize(widthSpec);
        int avail = Math.max(0, width - getPaddingLeft() - getPaddingRight());
        columns = WindowClass.columns(avail, minItemPx, gutterPx, maxColumns);
        int colW = WindowClass.columnWidth(avail, columns, gutterPx);
        int n = headings.size();
        int[] counts = new int[n], spans = new int[n], shape = new int[n];
        for (int g = 0; g < n; g++) {
            counts[g] = tiles.get(g).size();
            spans[g] = wordColumns(headings.get(g), colW);
            shape[g] = shapes.get(g);
        }
        ShelfMath.Place[] places = ShelfMath.plan(counts, spans, shape, columns);
        int bands = ShelfMath.bands(places);
        at.clear();
        dividers.clear();
        int y = getPaddingTop();
        for (int b = 0; b < bands; b++) {
            // The band's headings, side by side, as tall as the tallest.
            // Set on the tiles: a one-line heading beside a two-line one sits on its own tiles.
            int headH = 0;
            for (int g = 0; g < n; g++) {
                if (places[g].band != b) continue;
                View h = headings.get(g);
                int w = places[g].own ? avail : spanWidth(places[g].span, colW);
                h.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED));
                headH = Math.max(headH, h.getMeasuredHeight());
            }
            int bandTop = y, firstDivider = dividers.size();
            for (int g = 0; g < n; g++) {
                if (places[g].band != b) continue;
                View h = headings.get(g);
                int x = places[g].own ? 0 : GridMath.columnStart(places[g].column, colW, gutterPx);
                at.put(h, new int[] { x, y + headH - h.getMeasuredHeight() });
                if (!places[g].own && places[g].column > 0) dividers.add(new int[] { x - gutterPx / 2, bandTop, bandTop });
            }
            y += headH;
            // Its tiles: an own group in as many rows as it needs, a shared row in one.
            int rows = 1;
            for (int g = 0; g < n; g++) {
                if (places[g].band == b && places[g].own) rows = (counts[g] + columns - 1) / columns;
            }
            for (int r = 0; r < rows; r++) {
                List<View> row = new ArrayList<>();
                List<Integer> cols = new ArrayList<>();
                for (int g = 0; g < n; g++) {
                    if (places[g].band != b) continue;
                    List<View> mine = tiles.get(g);
                    for (int k = 0; k < mine.size(); k++) {
                        int rowOf = places[g].own ? k / columns : 0;
                        if (rowOf != r) continue;
                        row.add(mine.get(k));
                        cols.add(places[g].own ? k % columns : places[g].column + k);
                    }
                }
                int rowH = 0;
                for (View v : row) {
                    v.measure(MeasureSpec.makeMeasureSpec(colW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED));
                    rowH = Math.max(rowH, v.getMeasuredHeight());
                }
                for (int i = 0; i < row.size(); i++) {
                    View v = row.get(i);
                    if (v.getMeasuredHeight() != rowH) {
                        v.measure(MeasureSpec.makeMeasureSpec(colW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(rowH, MeasureSpec.EXACTLY));
                    }
                    at.put(v, new int[] { GridMath.columnStart(cols.get(i), colW, gutterPx), y });
                }
                y += rowH;
                if (r < rows - 1) y += rowGapPx;
            }
            for (int d = firstDivider; d < dividers.size(); d++) dividers.get(d)[2] = y;
        }
        y += getPaddingBottom();
        setMeasuredDimension(width, resolveSize(y, heightSpec));
    }

    @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
        int width = r - l;
        boolean rtl = getLayoutDirection() == LAYOUT_DIRECTION_RTL;
        for (int i = 0; i < getChildCount(); i++) {
            View child = getChildAt(i);
            int[] xy = at.get(child);
            if (xy == null || child.getVisibility() == GONE) continue;
            int w = child.getMeasuredWidth();
            int left = rtl ? width - getPaddingRight() - xy[0] - w : getPaddingLeft() + xy[0];
            child.layout(left, xy[1], left + w, xy[1] + child.getMeasuredHeight());
        }
    }
}
