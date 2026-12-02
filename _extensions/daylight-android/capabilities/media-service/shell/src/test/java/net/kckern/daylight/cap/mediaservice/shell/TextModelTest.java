package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public class TextModelTest {
    static final String ALMA = "{\"id\":\"readalong:scripture/bom/sebom/34541\",\"kind\":\"scripture\",\"title\":\"Alma 32\",\"byline\":\"Book of Mormon\","
            + "\"context\":{\"book\":\"Alma\",\"chapter\":32},\"rev\":\"abc\",\"timing\":{\"source\":\"estimated\",\"leadInMs\":0,\"tailMs\":0},"
            + "\"blocks\":[{\"t\":\"heading\",\"text\":\"Some Success\"},"
            + "{\"t\":\"verse\",\"n\":\"21\",\"chars\":40,\"lines\":[{\"text\":\"And now as I said\",\"indent\":false,\"break\":\"para\"}]},"
            + "{\"t\":\"verse\",\"n\":\"22\",\"chars\":30,\"lines\":[{\"text\":\"And now, behold\"}]}]}";

    @Test public void parsesBlocksTimingAndNames() throws Exception {
        TextModel m = TextModel.parse(new JSONObject(ALMA));
        assertEquals(3, m.blocks.size());
        assertFalse(m.blocks.get(0).timed());
        assertTrue(m.blocks.get(1).timed());
        assertEquals("verse 21", m.blockName(1));
        assertEquals("Alma 32:21", m.sheetTitle(1));
        assertEquals("And now as I said\n— Alma 32:21", m.copyText(1));
        assertEquals(TextModel.Source.ESTIMATED, m.source);
    }

    @Test public void talkParagraphsAndStanzasAreNumberedByKind() throws Exception {
        TextModel talk = TextModel.parse(new JSONObject("{\"id\":\"talk:a\",\"kind\":\"talk\",\"title\":\"Blessed Are the Peacemakers\",\"byline\":\"Elder Gary E. Stevenson\",\"rev\":\"r\","
                + "\"timing\":{\"source\":\"estimated\"},\"blocks\":[{\"t\":\"para\",\"chars\":5,\"lines\":[{\"text\":\"One.\"}]},{\"t\":\"heading\",\"text\":\"H\"},"
                + "{\"t\":\"para\",\"chars\":5,\"lines\":[{\"text\":\"Two.\"}]}]}"));
        assertEquals("paragraph 2", talk.blockName(2));
        assertEquals("Paragraph 2", talk.sheetTitle(2));
        assertEquals("Two.\n— Blessed Are the Peacemakers, Elder Gary E. Stevenson", talk.copyText(2));
        TextModel hymn = TextModel.parse(new JSONObject("{\"id\":\"singalong:hymn/5\",\"kind\":\"hymn\",\"title\":\"High\",\"byline\":\"Hymn 5\",\"rev\":\"r\","
                + "\"timing\":{\"source\":\"estimated\"},\"blocks\":[{\"t\":\"stanza\",\"n\":2,\"chars\":5,\"lines\":[{\"text\":\"a\"}]}]}"));
        assertEquals("stanza 2", hymn.blockName(0));
        TextModel poem = TextModel.parse(new JSONObject("{\"kind\":\"poem\",\"title\":\"P\",\"blocks\":[{\"t\":\"stanza\",\"lines\":[{\"text\":\"a\"}]}]}"));
        assertEquals("stanza", poem.blockName(0));
        assertEquals("Stanza", poem.sheetTitle(0));
    }

    @Test public void noBlocksIsNoText() throws Exception {
        assertNull(TextModel.parse(new JSONObject("{\"kind\":\"poem\",\"blocks\":[]}")));
        assertNull(TextModel.parse(null));
    }

    @Test public void notesKeepTheirRoleAndUnknownOnesAreNeverDropped() throws Exception {
        TextModel m = TextModel.parse(new JSONObject("{\"id\":\"x\",\"kind\":\"scripture\",\"title\":\"Doctrine and Covenants 58\",\"rev\":\"r\","
                + "\"timing\":{\"source\":\"anchored\",\"starts\":[null,null,null,5000]},"
                + "\"blocks\":[{\"t\":\"note\",\"role\":\"subtitle\",\"text\":\"August 1831\"},"
                + "{\"t\":\"note\",\"role\":\"something-new\",\"text\":\"N\"},"
                + "{\"t\":\"diagram\",\"lines\":[{\"text\":\"a\"},{\"text\":\"b\"}]},"
                + "{\"t\":\"verse\",\"n\":\"1\",\"lines\":[{\"text\":\"Hearken, O ye elders 1831\"}]}]}"));
        assertEquals(4, m.blocks.size());                       // indexes line up with home's starts
        assertEquals("subtitle", m.blocks.get(0).role);
        assertEquals("something-new", m.blocks.get(1).role);
        assertEquals("note", m.blocks.get(2).type);              // an unknown block kind is drawn as a plain note
        assertEquals("a\nb", m.blocks.get(2).text);
        assertFalse(m.blocks.get(2).timed());
        assertEquals(TextModel.Source.ANCHORED, m.source);
        assertArrayEquals(new long[] { -1, -1, -1, 5000 }, m.homeStarts);
        assertEquals(20, m.blocks.get(3).chars);                 // no chars from home: letters and digits counted here
        assertEquals("Doctrine and Covenants 58:1", m.sheetTitle(3)); // no context: the title
        assertNull(m.blockName(0));
    }

    @Test public void charsCountLettersAndDigitsLikeHome() {
        assertEquals(0, TextModel.countChars(null));
        assertEquals(9, TextModel.countChars("Alma₂’s 3 — ok!"));   // ₂ is a number (No), like home's \p{N}
        assertEquals(4, TextModel.countChars("한국 éa"));
        assertEquals(2, TextModel.countChars("𝐀𝐁"));                // supplementary code points count once
    }

    @Test public void homeCharsArePreferred() throws Exception {
        TextModel m = TextModel.parse(new JSONObject("{\"kind\":\"poem\",\"title\":\"P\",\"blocks\":[{\"t\":\"stanza\",\"n\":1,\"chars\":77,\"lines\":[{\"text\":\"ab\"}]}]}"));
        assertEquals(77, m.blocks.get(0).chars);
        assertEquals("P", m.copyText(0).substring(m.copyText(0).length() - 1));
        assertEquals(TextModel.Source.ESTIMATED, m.source);
        assertNull(m.homeStarts);
    }
}
