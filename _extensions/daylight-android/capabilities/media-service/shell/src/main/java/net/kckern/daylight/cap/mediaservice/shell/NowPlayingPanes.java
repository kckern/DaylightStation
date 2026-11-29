package net.kckern.daylight.cap.mediaservice.shell;

import net.kckern.daylight.shellkit.WindowClass;

/**
 * Now playing's arrangement for the window (the design system's window classes). Up to MEDIUM
 * it is one column: the stage (cover, lyrics, queue) over the deck, the column no wider than
 * {@link WindowClass#READABLE_MAX_DP} and centred, the class's margins at its sides. From
 * EXPANDED up it is Material 3's supporting pane: the stage takes the main pane and the deck
 * sits beside it, so the cover is as large as the window's height allows and the controls stay
 * a column's width instead of stretching across a tablet. The queue and the lyrics keep the
 * stage's place; with a deck beside them the strip that stands in for it in one column is not
 * needed. Fullscreen video, the small window and the controls over a picture are the video
 * layout's (VideoLayout), never two panes. Pure.
 */
final class NowPlayingPanes {
    /** The supporting pane's narrowest and widest (M3 supporting pane: about 360 dp, a little more for a full deck). */
    static final int SIDE_MIN_DP = 360, SIDE_MAX_DP = 480;
    /** The supporting pane's share of the content width, between those. */
    static final float SIDE_SHARE = 0.4f;

    private NowPlayingPanes() { }

    /** Two panes: a wide window (EXPANDED and up) showing the cover stage in the column. */
    static boolean twoPane(WindowClass wc, boolean portraitStage) {
        return portraitStage && wc.atLeast(WindowClass.EXPANDED);
    }

    /** The column's side padding: the class's margin, more to centre the content past its widest. */
    static int sideDp(int windowDp, WindowClass wc, boolean twoPane) {
        int max = twoPane ? WindowClass.PAGE_MAX_DP : WindowClass.READABLE_MAX_DP;
        return Math.max(wc.marginDp(), (windowDp - max) / 2);
    }

    /** The supporting pane's width for a content width (the window less the side padding). */
    static int supportingDp(int contentDp) {
        int share = Math.round(contentDp * SIDE_SHARE);
        return Math.max(SIDE_MIN_DP, Math.min(SIDE_MAX_DP, share));
    }
}
