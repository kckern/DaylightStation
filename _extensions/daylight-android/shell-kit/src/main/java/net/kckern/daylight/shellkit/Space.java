package net.kckern.daylight.shellkit;

/**
 * The spacing scale: every padding, margin and gap a native screen uses is a step of the 4 dp
 * grid (Material 3), named so screens stop writing loose numbers. Pure.
 */
public final class Space {
    private Space() { }

    /** 4 dp: an icon to its label, a line to the line under it. */
    public static final int XS = 4;
    /** 8 dp: inside a compact control, between a title and its supporting line. */
    public static final int S = 8;
    /** 12 dp: a gutter on a phone, between a cover and its words. */
    public static final int M = 12;
    /** 16 dp: a phone's page margin, a list item's padding. */
    public static final int L = 16;
    /** 24 dp: a tablet's page margin, a dialog's padding, the space above a section. */
    public static final int XL = 24;
    /** 32 dp: between unrelated blocks. */
    public static final int XXL = 32;

    /** {@code steps} steps of the 4 dp grid. */
    public static int grid(int steps) { return 4 * steps; }

    /** {@code dp} in pixels at {@code density} (DisplayMetrics.density), rounded. */
    public static int px(float density, int dp) { return Math.round(dp * density); }

    /** {@code dp} in pixels for {@code context}'s display. */
    public static int px(android.content.Context context, int dp) {
        return px(context.getResources().getDisplayMetrics().density, dp);
    }
}
