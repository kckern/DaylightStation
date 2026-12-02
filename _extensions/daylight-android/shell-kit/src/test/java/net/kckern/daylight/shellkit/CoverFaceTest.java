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

    @Test public void everySheetHeaderUsesOneRuleForAVideo() {
        assertTrue(CoverFace.isVideo(true, ""));
        assertTrue(CoverFace.isVideo(false, "movie"));
        assertTrue(CoverFace.isVideo(false, "episode"));
        assertTrue(CoverFace.isVideo(false, "Video"));
        assertTrue(CoverFace.isVideo(false, "clip"));
        assertFalse(CoverFace.isVideo(false, "album"));
        assertFalse(CoverFace.isVideo(false, null));
        assertEquals(CoverGlyph.Kind.VIDEO, CoverFace.glyphKind(CoverFace.isVideo(false, "movie"), CoverGlyph.Kind.TRACK));
        assertEquals("a browse page of a video kind has the video glyph too", CoverGlyph.Kind.VIDEO, CoverGlyph.of("movie"));
        assertEquals(CoverGlyph.Kind.ALBUM, CoverGlyph.of("album"));
    }

    @Test public void aTextItemWithoutArtShowsTheOpenBook() {
        assertEquals(CoverFace.Face.BOOK_GLYPH, CoverFace.forItem(false, false, "scripture"));
        assertEquals(CoverFace.Face.BOOK_GLYPH, CoverFace.forItem(false, false, "hymn"));
        assertEquals(CoverFace.Face.ART, CoverFace.forItem(false, true, "talk"));
        assertEquals(CoverFace.Face.NOTE, CoverFace.forItem(false, false, ""));
        assertEquals(CoverFace.Face.NOTE, CoverFace.forItem(false, false, null));
        assertEquals(CoverFace.Face.VIDEO_GLYPH, CoverFace.forItem(true, false, ""));
        assertEquals(CoverGlyph.Kind.BOOK, CoverFace.glyphKind(false, "poem", CoverGlyph.Kind.ALBUM));
        assertEquals(CoverGlyph.Kind.ALBUM, CoverFace.glyphKind(false, "", CoverGlyph.Kind.ALBUM));
        assertEquals(CoverGlyph.Kind.VIDEO, CoverFace.glyphKind(true, "", CoverGlyph.Kind.ALBUM));
    }
}
