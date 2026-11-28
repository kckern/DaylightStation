package net.kckern.daylight.cap.mediaservice.shell;

/** Where a video's picture sits in its window: Fit (whole, centred, out of the cutout) or Fill (cropped to the window). Pure. */
final class VideoFit {
    private VideoFit() { }

    enum Mode { FIT, FILL }

    static final class Insets {
        final int left, top, right, bottom;
        Insets(int left, int top, int right, int bottom) { this.left = left; this.top = top; this.right = right; this.bottom = bottom; }
    }

    /** The picture's rectangle in the window, in px; {@code left} and {@code top} may be negative (Fill crops). */
    static final class Box {
        final int left, top, width, height;
        Box(int left, int top, int width, int height) { this.left = left; this.top = top; this.width = width; this.height = height; }
    }

    /** Width over height on screen: the decoded size, its pixel ratio, a quarter turn not yet applied. 16:9 when unknown. */
    static float displayAspect(int width, int height, float pixelRatio, int rotationDegrees) {
        if (width <= 0 || height <= 0) return 16f / 9f;
        float par = pixelRatio > 0f ? pixelRatio : 1f;
        float a = width * par / height;
        return rotationDegrees == 90 || rotationDegrees == 270 ? 1f / a : a;
    }

    static Box place(Mode mode, int winW, int winH, Insets cutout, int vw, int vh, float par, int rotation) {
        float aspect = displayAspect(vw, vh, par, rotation);
        if (mode == Mode.FILL) {
            int w = winW, h = Math.round(w / aspect);
            if (h < winH) { h = winH; w = Math.round(h * aspect); }
            return new Box(Math.round((winW - w) / 2f), Math.round((winH - h) / 2f), w, h);
        }
        int availW = Math.max(1, winW - cutout.left - cutout.right), availH = Math.max(1, winH - cutout.top - cutout.bottom);
        int w = availW, h = Math.round(w / aspect);
        if (h > availH) { h = availH; w = Math.round(h * aspect); }
        return new Box(cutout.left + Math.round((availW - w) / 2f), cutout.top + Math.round((availH - h) / 2f), w, h);
    }

    /** A pinch out fills, a pinch in fits; a small one changes nothing. */
    static Mode afterPinch(Mode now, float scale) {
        if (scale > 1.05f) return Mode.FILL;
        if (scale < 0.95f) return Mode.FIT;
        return now;
    }

    static String chip(Mode mode) { return mode == Mode.FILL ? "Zoomed to fill" : "Original"; }

    /** The choice is kept per kind of item: a shared clip or a library film or show. */
    static String prefKey(String contentId) {
        String id = contentId == null ? "" : contentId;
        return id.startsWith("share:") || id.startsWith("yt:") || id.startsWith("youtube:") ? "shared" : "library";
    }
}
