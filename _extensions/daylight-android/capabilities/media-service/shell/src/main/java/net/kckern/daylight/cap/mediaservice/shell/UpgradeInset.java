package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The picture's inset while a share on this phone plays from its stream and its HD file downloads (ShareUpgrade): the
 * same idea as the screen's frame (a margin of about 6% each side, on dark), kept modest on a phone. The picture is
 * scaled about its centre and lifted a little, so the margin under it is the wider one and holds the "HD" mark, never
 * over the picture. Full-bleed again at the swap, in {@link #EXPAND_MS}. Pure.
 */
final class UpgradeInset {
    private UpgradeInset() { }

    /** The picture's scale while inset: 6% of the width each side. */
    static final float SCALE = 0.88f;
    /** Of the height the inset frees, the share above the picture (the rest is under it, for the mark). */
    static final float TOP_SHARE = 0.2f;
    /** The frame grows back to full-bleed over this, timed with the swap. */
    static final long EXPAND_MS = 300;

    /** The picture's vertical shift (px; negative is up) for a frame {@code heightPx} tall, inset or not. */
    static float translationY(int heightPx, boolean inset) {
        if (!inset || heightPx <= 0) return 0f;
        float freed = (1f - SCALE) * heightPx;
        return freed * TOP_SHARE - freed / 2f;
    }

    /** The margin under the inset picture (px), where the mark sits. */
    static int bottomMargin(int heightPx) {
        if (heightPx <= 0) return 0;
        return Math.round((1f - SCALE) * heightPx * (1f - TOP_SHARE));
    }

    /** The margin beside the inset picture (px). */
    static int sideMargin(int widthPx) {
        if (widthPx <= 0) return 0;
        return Math.round((1f - SCALE) * widthPx / 2f);
    }
}
