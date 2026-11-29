package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The art's frame in Now playing, decided from the art's real shape. Ratios are height over
 * width, as AspectFrame takes them. A video's picture is never cropped: it sits whole in a
 * frame of its own shape, limited to 16:9 (wide) and 2:3 (tall); square art stays square. Pure.
 */
final class ArtFrame {
    private ArtFrame() { }

    static final float WIDEST = 9f / 16f;
    static final float TALLEST = 1.5f;

    enum Fit { WHOLE, FILL }

    /** The art to draw: a video's landscape backdrop when it has one, else its art. */
    static String pick(boolean video, String backdrop, String art) {
        if (video && backdrop != null && backdrop.startsWith("https://")) return backdrop;
        return art;
    }

    /** The frame's ratio for a decoded bitmap of this size; a music cover is always square. */
    static float ratio(boolean video, int width, int height) {
        if (!video) return 1f;
        if (width <= 0 || height <= 0) return WIDEST;
        return Math.max(WIDEST, Math.min(TALLEST, (float) height / width));
    }

    /** As {@link #ratio} but {@code unknown} while the bitmap's size is not known (0). */
    static float ratioOr(boolean video, int width, int height, float unknown) {
        return width <= 0 || height <= 0 ? unknown : ratio(video, width, height);
    }

    /** A video's art is shown whole (centred, never cropped); a music cover fills its square. */
    static Fit fit(boolean video) { return video ? Fit.WHOLE : Fit.FILL; }

    /** The frame before the bitmap is measured: portrait for a film with no backdrop, else 16:9; square for music. */
    static float placeholder(boolean video, boolean hasBackdrop, boolean film) {
        if (!video) return 1f;
        return film && !hasBackdrop ? TALLEST : WIDEST;
    }
}
