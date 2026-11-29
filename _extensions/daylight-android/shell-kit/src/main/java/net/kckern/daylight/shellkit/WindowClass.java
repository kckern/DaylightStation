package net.kckern.daylight.shellkit;

/**
 * Material 3's window size classes, from the window's width in dp (2026-11-28 design system,
 * __docs/reference/android/design-system.md). A screen asks its class once per layout and
 * takes its margins, gutters, navigation form and column counts from it, so the phone and
 * the game tablet run the same code. Pure: no Android types, tested on the JVM.
 *
 * <ul>
 *   <li>COMPACT, under 600 dp: a phone in portrait. Bottom bar, 16 dp margins, bottom sheets.</li>
 *   <li>MEDIUM, 600 to 839: a phone in landscape, a small tablet. Navigation rail, 24 dp margins,
 *       bottom sheets no wider than 640 dp.</li>
 *   <li>EXPANDED, 840 to 1199: a tablet in portrait. Rail; sheets become centred dialogs.</li>
 *   <li>LARGE, 1200 to 1599: a tablet in landscape (the game tablet, 1280 dp).</li>
 *   <li>XLARGE, 1600 and up: a desktop-sized window.</li>
 * </ul>
 */
public enum WindowClass {
    COMPACT, MEDIUM, EXPANDED, LARGE, XLARGE;

    /** The widest a column of reading content (a list, a form) grows before it stops widening. */
    public static final int READABLE_MAX_DP = 720;
    /** The widest a page's content grows: past it, the page is centred with space either side. */
    public static final int PAGE_MAX_DP = 1440;
    /** The navigation rail's width (M3). */
    public static final int RAIL_DP = 80;
    /** A modal bottom sheet's widest at MEDIUM (M3). */
    public static final int SHEET_MAX_DP = 640;
    /** A centred dialog's width at EXPANDED and wider (M3 allows 280 to 560). */
    public static final int DIALOG_DP = 560;

    /** The class for a window {@code widthDp} wide ({@code Configuration.screenWidthDp}). */
    public static WindowClass of(int widthDp) {
        if (widthDp < 600) return COMPACT;
        if (widthDp < 840) return MEDIUM;
        if (widthDp < 1200) return EXPANDED;
        if (widthDp < 1600) return LARGE;
        return XLARGE;
    }

    /** The class of {@code context}'s current window. */
    public static WindowClass of(android.content.Context context) {
        return of(context.getResources().getConfiguration().screenWidthDp);
    }

    /** At least {@code other}: {@code MEDIUM.atLeast(MEDIUM)} is true. */
    public boolean atLeast(WindowClass other) { return ordinal() >= other.ordinal(); }

    /** The page's side margin: 16 dp on a phone, 24 dp from MEDIUM up. */
    public int marginDp() { return this == COMPACT ? Space.L : Space.XL; }

    /** The space between items in a grid or a shelf. */
    public int gutterDp() {
        switch (this) {
            case COMPACT: return Space.M;
            case MEDIUM: case EXPANDED: return Space.L;
            default: return Space.XL;
        }
    }

    /** A navigation rail (MEDIUM and wider) rather than a bottom bar. */
    public boolean rail() { return this != COMPACT; }

    /** Sheets are centred dialogs (EXPANDED and wider) rather than bottom sheets. */
    public boolean dialogSheets() { return atLeast(EXPANDED); }

    /**
     * The width the page's content has, in dp: the window less the rail and both margins,
     * capped at {@link #PAGE_MAX_DP}.
     */
    public int contentDp(int windowDp) {
        int w = windowDp - (rail() ? RAIL_DP : 0) - 2 * marginDp();
        return Math.max(0, Math.min(PAGE_MAX_DP, w));
    }

    /** How many columns of items at least {@code minItemDp} wide fit {@code availableDp}, with this class's gutter. */
    public int columnsFor(int availableDp, int minItemDp, int max) {
        return columns(availableDp, minItemDp, gutterDp(), max);
    }

    /**
     * How many equal columns of at least {@code minItemDp}, {@code gutterDp} apart, fit in
     * {@code availableDp}: never fewer than 1 nor more than {@code max}.
     */
    public static int columns(int availableDp, int minItemDp, int gutterDp, int max) {
        if (minItemDp <= 0) return Math.max(1, max);
        int n = (availableDp + gutterDp) / (minItemDp + gutterDp);
        return Math.max(1, Math.min(Math.max(1, max), n));
    }

    /** Each column's width when {@code columns} share {@code availableDp} with gutters between. */
    public static int columnWidth(int availableDp, int columns, int gutterDp) {
        int n = Math.max(1, columns);
        return Math.max(0, (availableDp - gutterDp * (n - 1)) / n);
    }
}
