package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import org.junit.Test;

public class CoverFaceTest {
    @Test public void anItemWithArtShowsIt() {
        assertEquals(CoverFace.Face.ART, CoverFace.forItem(true, true));
        assertEquals(CoverFace.Face.ART, CoverFace.forItem(false, true));
    }

    @Test public void aVideoWithoutArtShowsAVideoGlyphNeverANote() {
        assertEquals(CoverFace.Face.VIDEO_GLYPH, CoverFace.forItem(true, false));
    }

    @Test public void audioWithoutArtShowsTheNote() {
        assertEquals(CoverFace.Face.NOTE, CoverFace.forItem(false, false));
    }

    @Test public void theGlyphKindFollowsTheFace() {
        assertEquals(CoverGlyph.Kind.VIDEO, CoverFace.glyphKind(true, CoverGlyph.Kind.TRACK));
        assertEquals(CoverGlyph.Kind.TRACK, CoverFace.glyphKind(false, CoverGlyph.Kind.TRACK));
        assertEquals(CoverGlyph.Kind.BOOK, CoverFace.glyphKind(false, CoverGlyph.Kind.BOOK));
    }
}
