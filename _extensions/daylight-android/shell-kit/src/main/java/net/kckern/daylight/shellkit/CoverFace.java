package net.kckern.daylight.shellkit;

/** What a cover shows for an item: its art, else a glyph of its kind; a video never gets a music note. Pure. */
public final class CoverFace {
    public enum Face { ART, VIDEO_GLYPH, BOOK_GLYPH, NOTE }

    private CoverFace() { }

    public static Face forItem(boolean video, boolean hasArt) {
        return forItem(video, hasArt, "");
    }

    /** As above; a text item (home's textKind: scripture, talk, poem, hymn) with no art shows the open book. */
    public static Face forItem(boolean video, boolean hasArt, String textKind) {
        if (hasArt) return Face.ART;
        if (video) return Face.VIDEO_GLYPH;
        return textKind != null && !textKind.isEmpty() ? Face.BOOK_GLYPH : Face.NOTE;
    }

    /** A video by its flag, or by the library kind a page or row names (movie, episode, clip, video, film). */
    public static boolean isVideo(boolean flag, String kind) {
        if (flag) return true;
        if (kind == null) return false;
        switch (kind.toLowerCase(java.util.Locale.ROOT)) {
            case "video": case "movie": case "episode": case "clip": case "film":
            case "show": case "season": case "library-movies": case "library-shows": return true;
            default: return false;
        }
    }

    /** The placeholder kind for a cover with no art: the video glyph for a video, else the kind the caller had. */
    public static CoverGlyph.Kind glyphKind(boolean video, CoverGlyph.Kind otherwise) {
        return video ? CoverGlyph.Kind.VIDEO : otherwise;
    }

    /** As above; a text item's placeholder is the book. */
    public static CoverGlyph.Kind glyphKind(boolean video, String textKind, CoverGlyph.Kind otherwise) {
        if (video) return CoverGlyph.Kind.VIDEO;
        return textKind != null && !textKind.isEmpty() ? CoverGlyph.Kind.BOOK : otherwise;
    }
}
