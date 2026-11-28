package net.kckern.daylight.shellkit;

/** What a cover shows for an item: its art, else a glyph of its kind; a video never gets a music note. Pure. */
public final class CoverFace {
    public enum Face { ART, VIDEO_GLYPH, NOTE }

    private CoverFace() { }

    public static Face forItem(boolean video, boolean hasArt) {
        if (hasArt) return Face.ART;
        return video ? Face.VIDEO_GLYPH : Face.NOTE;
    }

    /** The placeholder kind for a cover with no art: the video glyph for a video, else the kind the caller had. */
    public static CoverGlyph.Kind glyphKind(boolean video, CoverGlyph.Kind otherwise) {
        return video ? CoverGlyph.Kind.VIDEO : otherwise;
    }
}
