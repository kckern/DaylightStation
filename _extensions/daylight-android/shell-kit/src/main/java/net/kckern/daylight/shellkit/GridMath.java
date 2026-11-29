package net.kckern.daylight.shellkit;

/**
 * Where each item of an {@link AdaptiveGrid} goes: items fill a row left to right, {@code columns}
 * to a row; a full-span item (a section heading, a note) ends the row it would have joined and
 * takes a row of its own. Pure, so the flow is tested on the JVM.
 */
public final class GridMath {
    private GridMath() { }

    /** One item's place: its row (from 0) and its column (from 0; 0 for a full-span item). */
    public static final class Cell {
        public final int row, column;
        public final boolean fullSpan;
        Cell(int row, int column, boolean fullSpan) { this.row = row; this.column = column; this.fullSpan = fullSpan; }
        @Override public String toString() { return row + ":" + column + (fullSpan ? "*" : ""); }
    }

    /** The cell of each item, in order; {@code fullSpan[i]} says item i spans every column. */
    public static Cell[] plan(boolean[] fullSpan, int columns) {
        int n = Math.max(1, columns);
        Cell[] cells = new Cell[fullSpan.length];
        int row = 0, col = 0;
        boolean rowOpen = false;
        for (int i = 0; i < fullSpan.length; i++) {
            if (fullSpan[i]) {
                if (rowOpen) { row++; col = 0; rowOpen = false; }
                cells[i] = new Cell(row, 0, true);
                row++;
                continue;
            }
            if (col == n) { row++; col = 0; }
            cells[i] = new Cell(row, col, false);
            col++;
            rowOpen = true;
        }
        return cells;
    }

    /** How many rows {@link #plan} makes. */
    public static int rows(Cell[] cells) {
        int max = -1;
        for (Cell c : cells) max = Math.max(max, c.row);
        return max + 1;
    }

    /** The x of {@code column}'s left edge, left to right (an RTL caller mirrors it). */
    public static int columnStart(int column, int columnWidth, int gutter) {
        return column * (columnWidth + gutter);
    }
}
