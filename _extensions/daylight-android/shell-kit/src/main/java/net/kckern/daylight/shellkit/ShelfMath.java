package net.kckern.daylight.shellkit;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Where each group of a {@link SystemShelf} goes (the Games tab: one group per console). A group
 * with at least a row of items keeps rows of its own, in the given order. The smaller ones come
 * last, packed into shared rows so a console with one game does not take a whole row: each box
 * shape (tall, square, wide) is packed on its own, largest first into the first row with room,
 * so a row's boxes are alike in height; then rows of different shapes are merged where they fit
 * together. Inside a shared row the groups keep the given order, and the shared rows follow
 * their first group.
 * Pure, so the packing is tested on the JVM.
 */
public final class ShelfMath {
    private ShelfMath() { }

    /** Box shapes, from the cover's width over height. */
    public static final int TALL = 0, SQUARE = 1, WIDE = 2;

    /** The shape class of a cover aspect (width / height). */
    public static int shape(double aspect) {
        if (aspect < 0.85) return TALL;
        if (aspect > 1.15) return WIDE;
        return SQUARE;
    }

    /** One group's place: its band (from 0), its first column and the columns it takes; own = rows of its own. */
    public static final class Place {
        public final int band, column, span;
        public final boolean own;
        Place(int band, int column, int span, boolean own) { this.band = band; this.column = column; this.span = span; this.own = own; }
        @Override public String toString() { return band + ":" + column + "+" + span + (own ? "*" : ""); }
    }

    /**
     * Each group's place. {@code counts[i]} is group i's items, {@code spans[i]} the columns it
     * needs (at least its items; more when its heading needs them), {@code shapes[i]} its box shape.
     */
    public static Place[] plan(int[] counts, int[] spans, int[] shapes, int columns) {
        int cols = Math.max(1, columns);
        int n = counts.length;
        Place[] out = new Place[n];
        int[] span = new int[n];
        List<Integer> small = new ArrayList<>();
        int band = 0;
        for (int i = 0; i < n; i++) {
            span[i] = Math.max(1, Math.min(cols, Math.max(counts[i], spans[i])));
            if (counts[i] >= cols) out[i] = new Place(band++, 0, cols, true);
            else small.add(i);
        }
        // Each shape packed on its own (largest first, the given order breaking ties), so a row's
        // boxes are alike; then rows of different shapes merged where they fit together.
        List<List<Integer>> shared = new ArrayList<>();
        for (int shape : new int[] { TALL, SQUARE, WIDE }) {
            List<Integer> mine = new ArrayList<>();
            for (int i : small) if (shapes[i] == shape || (shape == SQUARE && shapes[i] != TALL && shapes[i] != WIDE)) mine.add(i);
            Collections.sort(mine, (a, b) -> span[b] != span[a] ? span[b] - span[a] : a - b);
            shared.addAll(firstFit(mine, span, cols));
        }
        List<Integer> rowSpans = new ArrayList<>();
        for (int r = 0; r < shared.size(); r++) rowSpans.add(r);
        int[] used = new int[shared.size()];
        for (int r = 0; r < shared.size(); r++) for (int i : shared.get(r)) used[r] += span[i];
        Collections.sort(rowSpans, (a, b) -> used[b] != used[a] ? used[b] - used[a] : a - b);
        List<List<Integer>> merged = new ArrayList<>();
        List<Integer> mergedUsed = new ArrayList<>();
        for (int r : rowSpans) {
            int pick = -1;
            for (int m = 0; m < merged.size() && pick < 0; m++) if (mergedUsed.get(m) + used[r] <= cols) pick = m;
            if (pick < 0) { merged.add(new ArrayList<>()); mergedUsed.add(0); pick = merged.size() - 1; }
            merged.get(pick).addAll(shared.get(r));
            mergedUsed.set(pick, mergedUsed.get(pick) + used[r]);
        }
        shared = merged;
        for (List<Integer> row : shared) Collections.sort(row);
        Collections.sort(shared, (a, b) -> a.get(0) - b.get(0));
        for (List<Integer> row : shared) {
            int col = 0;
            for (int i : row) {
                out[i] = new Place(band, col, span[i], false);
                col += span[i];
            }
            band++;
        }
        return out;
    }

    /** Groups into rows of {@code cols} columns, each into the first row with room. */
    private static List<List<Integer>> firstFit(List<Integer> order, int[] span, int cols) {
        List<List<Integer>> rows = new ArrayList<>();
        List<Integer> used = new ArrayList<>();
        for (int i : order) {
            int pick = -1;
            for (int r = 0; r < rows.size() && pick < 0; r++) if (used.get(r) + span[i] <= cols) pick = r;
            if (pick < 0) { rows.add(new ArrayList<>()); used.add(0); pick = rows.size() - 1; }
            rows.get(pick).add(i);
            used.set(pick, used.get(pick) + span[i]);
        }
        return rows;
    }

    /** How many bands {@link #plan} makes. */
    public static int bands(Place[] places) {
        int max = -1;
        for (Place p : places) max = Math.max(max, p.band);
        return max + 1;
    }
}
