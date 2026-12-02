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
}
