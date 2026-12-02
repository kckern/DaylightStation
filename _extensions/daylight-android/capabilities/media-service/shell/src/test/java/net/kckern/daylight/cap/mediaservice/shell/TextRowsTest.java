package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** Search rows of scripture, talks, hymns and poems (readalong spec 10.2, 10.3, 10.8). */
public class TextRowsTest {
    private static JSONObject row(String json) throws Exception { return new JSONObject(json); }

    private static final String CHAPTER = "{\"id\":\"p:readalong:scripture/bom/sebom/34541\",\"contentId\":\"readalong:scripture/bom/sebom/34541\","
            + "\"title\":\"Alma 32\",\"kind\":\"chapter\",\"textKind\":\"scripture\",\"volumeTitle\":\"Book of Mormon\","
            + "\"heading\":\"Some Success among the Poor\",\"reference\":\"Alma 32\",\"durationSec\":660,\"match\":{\"kind\":\"heading\"}}";
    private static final String VERSE_REF = "{\"id\":\"p:readalong:scripture/bom/sebom/34541\",\"contentId\":\"readalong:scripture/bom/sebom/34541\","
            + "\"title\":\"Alma 32\",\"kind\":\"verse\",\"textKind\":\"scripture\",\"reference\":\"Alma 32\",\"block\":24,"
            + "\"verseText\":\"And now as I said concerning faith\",\"match\":{\"kind\":\"reference\",\"verse\":\"21\",\"block\":24}}";
    private static final String VERSE_WORDS = "{\"id\":\"p:readalong:scripture/bom/sebom/34541\",\"contentId\":\"readalong:scripture/bom/sebom/34541\","
            + "\"title\":\"Alma 32\",\"kind\":\"verse\",\"textKind\":\"scripture\",\"block\":24,"
            + "\"match\":{\"kind\":\"phrase\",\"verse\":21,\"block\":24,\"snippet\":\"…faith is not to have a perfect knowledge…\"}}";
    private static final String TALK = "{\"id\":\"p:talk:ldsgc/ldsgc202510/13\",\"contentId\":\"talk:ldsgc/ldsgc202510/13\","
            + "\"title\":\"Blessed Are the Peacemakers\",\"kind\":\"lecture\",\"textKind\":\"talk\",\"speaker\":\"Elder Gary E. Stevenson\","
            + "\"conference\":\"October 2025\",\"durationSec\":780,\"match\":{\"kind\":\"name\",\"field\":\"title\"}}";
    private static final String TALK_WORDS = "{\"id\":\"p:talk:ldsgc/ldsgc202510/13\",\"contentId\":\"talk:ldsgc/ldsgc202510/13\","
            + "\"title\":\"Blessed Are the Peacemakers\",\"kind\":\"lecture\",\"textKind\":\"talk\",\"speaker\":\"Elder Gary E. Stevenson\","
            + "\"conference\":\"October 2025\",\"durationSec\":780,\"block\":8,\"match\":{\"kind\":\"words\",\"block\":8,\"snippet\":\"…peacemaking in our communities…\"}}";
    private static final String HYMN = "{\"id\":\"p:singalong:hymn/5\",\"contentId\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\","
            + "\"kind\":\"hymn\",\"textKind\":\"hymn\",\"number\":5,\"durationSec\":240,\"match\":{\"kind\":\"name\"}}";
    private static final String POEM = "{\"id\":\"p:readalong:poetry/remedy/01\",\"contentId\":\"readalong:poetry/remedy/01\",\"title\":\"i thank You God\","
            + "\"kind\":\"poem\",\"textKind\":\"poem\",\"author\":\"e. e. cummings\",\"durationSec\":63}";
    private static final String BOOK = "{\"id\":\"c:text:scripture/bom/alma\",\"contentId\":\"text:scripture/bom/alma\",\"title\":\"Alma\","
            + "\"kind\":\"scripture-book\",\"textKind\":\"scripture\",\"chapters\":63,\"volumeTitle\":\"Book of Mormon\",\"match\":{\"kind\":\"book\"}}";
    private static final String SPEAKER = "{\"id\":\"c:text:talk/speaker/gary-e-stevenson\",\"contentId\":\"text:talk/speaker/gary-e-stevenson\","
            + "\"title\":\"Gary E. Stevenson\",\"kind\":\"talk-speaker\",\"textKind\":\"talk\",\"talks\":2,\"match\":{\"kind\":\"name\",\"field\":\"speaker\"}}";

    @Test public void aChapterSaysItsVolumeHeadingAndLength() throws Exception {
        assertEquals("Alma 32", TextRows.title(row(CHAPTER)));
        assertEquals("Book of Mormon · Some Success among the Poor · 11 min", TextRows.line(row(CHAPTER)));
    }

    @Test public void aVerseByReferenceIsNamedToTheVerseAndBeginsWithItsWords() throws Exception {
        assertEquals("Alma 32:21", TextRows.title(row(VERSE_REF)));
        assertEquals("And now as I said concerning faith", TextRows.line(row(VERSE_REF)));
        assertFalse(TextRows.byWords(row(VERSE_REF)));
    }

    @Test public void aVerseByItsWordsShowsTheSnippet() throws Exception {
        assertEquals("Alma 32:21", TextRows.title(row(VERSE_WORDS)));
        assertEquals("…faith is not to have a perfect knowledge…", TextRows.line(row(VERSE_WORDS)));
        assertTrue(TextRows.byWords(row(VERSE_WORDS)));
    }

    @Test public void aBookSaysItsVolumeAndChapters() throws Exception {
        assertEquals("Book of Mormon · 63 chapters", TextRows.line(row(BOOK)));
        assertEquals("Book of Mormon · 1 chapter", TextRows.line(row(BOOK.replace("63", "1"))));
    }

    @Test public void aTalkSaysSpeakerConferenceAndLength() throws Exception {
        assertEquals("Elder Gary E. Stevenson · October 2025 · 13 min", TextRows.line(row(TALK)));
        JSONObject withSession = row(TALK).put("session", "Saturday Morning");
        assertEquals("Elder Gary E. Stevenson · October 2025 · Saturday Morning · 13 min", TextRows.line(withSession));
    }

    @Test public void aTalkByItsWordsDropsTheOfficeAndQuotes() throws Exception {
        assertEquals("Gary E. Stevenson · “…peacemaking in our communities…”", TextRows.line(row(TALK_WORDS)));
        assertEquals("Russell M. Nelson", TextRows.plainName("President Russell M. Nelson"));
        assertEquals("Camille N. Johnson", TextRows.plainName("Sister Camille N. Johnson"));
    }

    @Test public void aSpeakerCountsTheirTalks() throws Exception {
        assertEquals("2 conference talks", TextRows.line(row(SPEAKER)));
        assertEquals("1 conference talk", TextRows.line(row(SPEAKER.replace("\"talks\":2", "\"talks\":1"))));
    }

    @Test public void aHymnSaysItsNumberAndLength() throws Exception {
        assertEquals("Hymn 5 · 4 min", TextRows.line(row(HYMN)));
        JSONObject byLine = row(HYMN).put("match", new JSONObject("{\"kind\":\"phrase\",\"block\":1,\"snippet\":\"…a banner is unfurled…\"}"));
        assertEquals("Hymn 5 · “…a banner is unfurled…”", TextRows.line(byLine));
    }

    @Test public void aPoemSaysItsAuthorAndLength() throws Exception {
        assertEquals("e. e. cummings · 1 min", TextRows.line(row(POEM)));
    }

    @Test public void aNonTextRowKeepsItsSubtitle() throws Exception {
        assertEquals("Rush", TextRows.line(row("{\"title\":\"Limelight\",\"kind\":\"track\",\"subtitle\":\"Rush\"}")));
        assertEquals("Limelight", TextRows.title(row("{\"title\":\"Limelight\",\"kind\":\"track\"}")));
    }

    @Test public void highlightsAreTheQueryWordsAsWholeWords() {
        int[] r = TextRows.highlights("…faith is not to have a perfect knowledge…", "Faith knowledge");
        assertArrayEquals(new int[] { 1, 6, 32, 41 }, r);
        // "&" and "and" are the same word; a word inside another is not a hit.
        assertArrayEquals(new int[] { 5, 6 }, TextRows.highlights("love & faith", "and"));
        assertArrayEquals(new int[0], TextRows.highlights("faithful", "faith"));
        assertArrayEquals(new int[0], TextRows.highlights("", "faith"));
        assertArrayEquals(new int[] { 4, 9 }, TextRows.highlights("“…, peace…”", "peace"));
    }

    @Test public void aVerseOrParagraphHitStartsAtItsBlock() throws Exception {
        assertEquals(24, TextRows.startBlock(row(VERSE_REF)));
        assertEquals(24, TextRows.startBlock(row(VERSE_WORDS)));
        assertEquals(8, TextRows.startBlock(row(TALK_WORDS)));
        assertEquals(-1, TextRows.startBlock(row(CHAPTER)));
        assertEquals(-1, TextRows.startBlock(row(TALK)));
        assertEquals("a hymn plays from the start", -1, TextRows.startBlock(row(HYMN).put("block", 1)));
    }

    @Test public void theContainerOfATalkOrAPoemIsFromItsId() {
        assertEquals("text:talk/ldsgc/ldsgc202510", TextRows.container("talk:ldsgc/ldsgc202510/13"));
        assertEquals("text:talk/ldsgc/ldsgc202510", TextRows.container("talk:ldsgc202510/13"));
        assertEquals("text:poem/remedy", TextRows.container("readalong:poetry/remedy/01"));
        assertEquals("", TextRows.container("singalong:hymn/5"));
        assertEquals("", TextRows.container("readalong:scripture/bom/sebom/34541"));
        assertEquals("bom", TextRows.volume("readalong:scripture/bom/sebom/34541"));
        assertEquals("", TextRows.volume("talk:ldsgc/ldsgc202510/13"));
    }

    @Test public void aChaptersBookIsFoundOnItsVolumeByName() throws Exception {
        assertEquals("Alma", TextRows.bookName(row(CHAPTER)));
        assertEquals("1 Nephi", TextRows.bookName(row("{\"title\":\"1 Nephi 3\",\"textKind\":\"scripture\"}")));
        assertEquals("Doctrine and Covenants", TextRows.bookName(row("{\"title\":\"x\",\"reference\":\"Doctrine and Covenants 4\"}")));
        JSONObject level = row("{\"ok\":true,\"items\":[{\"id\":\"text:scripture/bom/1-nephi\",\"title\":\"1 Nephi\"},"
                + "{\"id\":\"text:scripture/bom/alma\",\"title\":\"Alma\"}]}");
        assertEquals("text:scripture/bom/alma", TextRows.bookIn(level, "alma"));
        assertEquals("", TextRows.bookIn(level, "Helaman"));
        assertEquals("", TextRows.bookIn(null, "Alma"));
    }

    @Test public void homesListIdLeadsAndAHymnHasNone() throws Exception {
        assertEquals("text:scripture/bom/alma", TextRows.listOf(row(CHAPTER).put("listId", "text:scripture/bom/alma")));
        assertNull("an older home: worked out by the caller", TextRows.listOf(row(CHAPTER)));
        assertNull("not a text: id", TextRows.listOf(row(TALK).put("listId", "plex:9")));
        assertEquals("", TextRows.listOf(row(HYMN).put("listId", "text:hymn")));
    }

    @Test public void aTapPlaysFromItselfWithItsListAfterIt() throws Exception {
        assertEquals("p:talk:ldsgc/ldsgc202510/13|text:talk/ldsgc/ldsgc202510", TextRows.tapId(row(TALK), "text:talk/ldsgc/ldsgc202510"));
        assertEquals("p:singalong:hymn/5", TextRows.tapId(row(HYMN), "text:hymn"));
        assertEquals("p:readalong:scripture/bom/sebom/34541", TextRows.tapId(row(CHAPTER), ""));
    }

    @Test public void theHoldSheetSaysWhereGoToGoes() throws Exception {
        assertEquals("Go to Alma", TextRows.goToWords(row(CHAPTER)));
        assertEquals("Go to October 2025", TextRows.goToWords(row(TALK)));
        assertEquals("Play the chapter from the start", TextRows.playFromStartWords("verse"));
        assertEquals("Play from the start", TextRows.playFromStartWords("chapter"));
    }

    @Test public void keepSaysWhatItKeeps() {
        assertEquals("Keep this chapter", TextRows.keepOneWords("scripture"));
        assertEquals("Keep this talk", TextRows.keepOneWords("talk"));
        assertEquals("Keep this hymn", TextRows.keepOneWords("hymn"));
        assertEquals("Keep this poem", TextRows.keepOneWords("poem"));
        assertEquals("Keep Alma", TextRows.keepWholeWords("Alma"));
        assertEquals("Keep October 2025", TextRows.keepWholeWords("October 2025"));
        assertEquals("Keep the collection", TextRows.keepWholeWords(""));
        assertEquals("Keep the collection", TextRows.keepWholeWords(null));
    }

    @Test public void aTextRowWithoutArtShowsItsKindsGlyph() throws Exception {
        assertEquals("book", TextRows.glyph(row(CHAPTER)));
        assertEquals("book", TextRows.glyph(row(VERSE_WORDS)));
        assertEquals("book", TextRows.glyph(row(POEM)));
        assertEquals("book", TextRows.glyph(row(BOOK)));
        assertEquals("hymn", TextRows.glyph(row(HYMN)));
        assertEquals("lecture", TextRows.glyph(row(TALK)));
        assertEquals("talk-speaker", TextRows.glyph(row(SPEAKER)));
        assertNull(TextRows.glyph(row("{\"title\":\"Limelight\",\"kind\":\"track\"}")));
    }

    @Test public void theNowPlayingByline() throws Exception {
        assertEquals("Elder Gary E. Stevenson", TextRows.byline(row(TALK)));
        assertEquals("e. e. cummings", TextRows.byline(row(POEM)));
        assertEquals("Book of Mormon", TextRows.byline(row(CHAPTER)));
        assertEquals("Hymn 5", TextRows.byline(row(HYMN)));
    }

    @Test public void searchTelemetryCountsTextReferenceAndWords() throws Exception {
        JSONObject answer = row("{\"reference\":" + VERSE_REF + ",\"groups\":[{\"key\":\"scripture\",\"items\":[" + CHAPTER + "," + VERSE_WORDS + "]},"
                + "{\"key\":\"talks\",\"items\":[" + TALK_WORDS + ",{\"title\":\"A Plex lecture\",\"kind\":\"lecture\"}]},"
                + "{\"key\":\"hymns\",\"items\":[" + HYMN + "]},{\"key\":\"tracks\",\"items\":[{\"title\":\"x\"}]}]}");
        TextRows.Counts c = TextRows.counts(answer);
        assertEquals(5, c.text);
        assertTrue(c.reference);
        assertEquals(2, c.textMatches);
        assertEquals(7, c.rows);
        TextRows.Counts none = TextRows.counts(row("{\"groups\":[]}"));
        assertEquals(0, none.text);
        assertFalse(none.reference);
    }

    @Test public void plexLateSaysSoEvenWithNothing() {
        SearchState some = SearchState.of("alma", true, false, 3, null, SearchRetry.Waiting.NONE, true);
        assertEquals("Music and video aren't answering · showing scripture, talks and hymns", some.line);
        SearchState none = SearchState.of("alma", true, false, 0, null, SearchRetry.Waiting.NONE, true);
        assertEquals(some.line, none.line);
        assertEquals("", SearchState.of("alma", true, false, 3, null, SearchRetry.Waiting.NONE, false).line);
    }
}
