package net.kckern.daylight.shellkit;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class CoverGlyphTest {
    /** Home's speaker row (a list of conference talks) is drawn as a person, as a Plex speaker is. */
    @Test public void aTalkSpeakerIsAPerson() {
        assertEquals(CoverGlyph.Kind.PERSON, CoverGlyph.of("talk-speaker"));
        assertEquals(CoverGlyph.Kind.PERSON, CoverGlyph.of("speaker"));
        assertEquals(CoverGlyph.Kind.BOOK, CoverGlyph.of("lecture"));
        assertEquals(CoverGlyph.Kind.ALBUM, CoverGlyph.of(null));
    }

    /** Scripture and poems draw an open book, a hymn the hymnal (readalong spec 10.2). */
    @Test public void textKindsHaveTheirGlyphs() {
        assertEquals(CoverGlyph.Kind.BOOK, CoverGlyph.of("chapter"));
        assertEquals(CoverGlyph.Kind.BOOK, CoverGlyph.of("verse"));
        assertEquals(CoverGlyph.Kind.BOOK, CoverGlyph.of("poem"));
        assertEquals(CoverGlyph.Kind.BOOK, CoverGlyph.of("scripture-book"));
        assertEquals(CoverGlyph.Kind.HYMN, CoverGlyph.of("hymn"));
    }
}
