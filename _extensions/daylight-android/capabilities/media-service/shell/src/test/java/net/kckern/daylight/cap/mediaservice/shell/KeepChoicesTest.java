package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

public class KeepChoicesTest {
    @Test public void aMusicTrackOffersTheTrackThenTheAlbum() {
        assertEquals(Arrays.asList("track", "album"), KeepChoices.of("music", true));
        assertEquals(Arrays.asList("track", "album"), KeepChoices.of("track", true));
        assertEquals("Keep this track", KeepChoices.words("track"));
        assertEquals("Keep the album", KeepChoices.words("album"));
    }

    @Test public void aBookIsAlwaysWhole() {
        assertEquals(Collections.singletonList("book"), KeepChoices.of("book", true));
        assertEquals(Collections.singletonList("book"), KeepChoices.of("part", true));
        assertEquals(Collections.singletonList("book"), KeepChoices.of("lecture", true));
    }

    @Test public void aPageKeepsItsWhole() {
        assertEquals(Collections.singletonList("album"), KeepChoices.of("album", false));
        assertEquals(Collections.singletonList("list"), KeepChoices.of("playlist", false));
    }

    @Test public void onMobileDataTheSheetOffersOnceNotARule() {
        assertTrue(KeepChoices.offerMobileOnce(/*onMobile*/ true, /*mobileAllowed*/ false));
        assertFalse(KeepChoices.offerMobileOnce(false, false));
        assertFalse(KeepChoices.offerMobileOnce(true, true));
    }

    @Test public void theSheetShowsOnlyWhenThereIsAChoice() {
        assertTrue(KeepChoices.asks(KeepChoices.of("track", true), false));
        assertFalse(KeepChoices.asks(KeepChoices.of("book", true), false));
        assertTrue(KeepChoices.asks(KeepChoices.of("book", true), true));
    }

    @Test public void aOneTrackKeepAsksThePayloadForThatTrackOnly() {
        String id = KeepChoices.trackKeepId("p:plex:20|plex:9");
        assertEquals("p:plex:20|plex:9#track", id);
        assertEquals("p:plex:20|plex:9", KeepChoices.baseId(id));
        assertEquals(Collections.singletonList("plex:20"), KeepChoices.onlyOf(id));
        assertTrue("the album keep of the same track is the whole", KeepChoices.onlyOf("p:plex:20|plex:9").isEmpty());
        assertEquals(id, KeepChoices.trackKeepId(id));
    }

    /** "Download now on mobile data": the sync it starts sees everything ready (the new keep is not listed yet) and must not end the "once". */
    @Test public void mobileOnceSurvivesTheSyncItStartsBeforeTheKeepIsListed() {
        assertFalse(KeepChoices.mobileOnceDone(true, 1_000, 1_000 + 5_000));
    }

    @Test public void mobileOnceEndsWhenEverythingIsReadyAfterTheGracePeriod() {
        assertTrue(KeepChoices.mobileOnceDone(true, 1_000, 1_000 + KeepChoices.MOBILE_ONCE_GRACE_MS + 1));
    }

    @Test public void mobileOnceStaysWhileSomethingIsStillDownloading() {
        assertFalse(KeepChoices.mobileOnceDone(false, 1_000, 1_000 + 10 * KeepChoices.MOBILE_ONCE_GRACE_MS));
    }

    @Test public void aMobileOnceWithNoRecordedTimeEndsWhenReady() {
        assertTrue(KeepChoices.mobileOnceDone(true, 0, 5_000));
    }

    /** A reboot or a clock set back makes "now" earlier than when it was asked: the once is over, ready or not. */
    @Test public void mobileOnceIsOverWhenTheClockIsBeforeWhenItWasAsked() {
        assertFalse(KeepChoices.mobileOnceOn(10_000, 5_000));
        assertTrue(KeepChoices.mobileOnceDone(true, 10_000, 5_000));
        assertTrue(KeepChoices.mobileOnceOn(10_000, 10_000));
        assertTrue(KeepChoices.mobileOnceOn(0, 5_000));
    }

    // ── readalong (spec 6.1, 12) ──

    @Test public void aScriptureChapterOffersTheChapterThenItsBook() {
        String book = KeepChoices.textWhole("scripture", "readalong:scripture/bom/sebom/31103", "text:scripture/bom/alma");
        assertEquals("text:scripture/bom/alma", book);
        assertEquals(Arrays.asList("track", "album"), KeepChoices.ofText("scripture", book, "text:scripture/bom/alma"));
        String name = KeepChoices.textWholeName("scripture", "Alma 32", "Book of Mormon");
        assertEquals("Alma", name);
        assertEquals("Keep this chapter", KeepChoices.textWords("track", "scripture", name));
        assertEquals("Keep Alma", KeepChoices.textWords("album", "scripture", name));
        assertEquals("Keep 1 Nephi", KeepChoices.textWords("album", "scripture", KeepChoices.textWholeName("scripture", "1 Nephi 3", "")));
    }

    @Test public void aChapterPlayingAloneOffersOnlyItselfNeverAVolume() {
        assertEquals("", KeepChoices.textWhole("scripture", "readalong:scripture/bom/sebom/31103", ""));
        assertEquals("", KeepChoices.textWhole("scripture", "readalong:scripture/bom/sebom/31103", "menu:fhe"));
        assertEquals(Collections.singletonList("track"), KeepChoices.ofText("scripture", "", ""));
    }

    @Test public void aTalkOffersTheTalkThenItsConferenceWhateverListItPlaysFrom() {
        String conf = KeepChoices.textWhole("talk", "talk:ldsgc/ldsgc202510/12", "text:talk/speaker/gary-e-stevenson");
        assertEquals("text:talk/ldsgc/ldsgc202510", conf);
        assertEquals(Arrays.asList("track", "album"), KeepChoices.ofText("talk", conf, ""));
        assertEquals("Keep this talk", KeepChoices.textWords("track", "talk", "October 2025"));
        assertEquals("Keep October 2025", KeepChoices.textWords("album", "talk", KeepChoices.textWholeName("talk", "A talk", "October 2025")));
    }

    @Test public void aPoemOffersThePoemThenTheCollection() {
        String coll = KeepChoices.textWhole("poem", "readalong:poetry/remedy/01", "");
        assertEquals("text:poem/remedy", coll);
        assertEquals(Arrays.asList("track", "album"), KeepChoices.ofText("poem", coll, ""));
        assertEquals("Keep this poem", KeepChoices.textWords("track", "poem", ""));
        assertEquals("Keep the collection", KeepChoices.textWords("album", "poem", "Remedy"));
    }

    @Test public void aHymnIsMusicTheHymnAndItsPlaylistNeverTheHymnal() {
        assertEquals("", KeepChoices.textWhole("hymn", "singalong:hymn/5", "text:hymn"));
        assertEquals(Collections.singletonList("track"), KeepChoices.ofText("hymn", "", ""));
        assertEquals(Arrays.asList("track", "list"), KeepChoices.ofText("hymn", "", "menu:sunday"));
        assertEquals("Keep this hymn", KeepChoices.textWords("track", "hymn", ""));
        assertEquals("Keep the playlist", KeepChoices.textWords("list", "hymn", ""));
        assertFalse("one choice keeps at once", KeepChoices.asks(KeepChoices.ofText("hymn", "", ""), false));
    }

    /** A hymn played from home's hymnal (a text: list) never offers the playlist: it would keep every hymn. */
    @Test public void aHymnFromTheHymnalOffersOnlyItself() {
        assertEquals(Collections.singletonList("track"), KeepChoices.ofText("hymn", "", "text:hymn"));
        assertEquals(Collections.singletonList("track"), KeepChoices.ofText("hymn", "", "text:hymn/favourites"));
    }

    /** Only a book's list is a scripture whole: a volume (text:scripture/bom) never is. */
    @Test public void aVolumeIsNeverTheWholeOfAChapter() {
        assertEquals("", KeepChoices.textWhole("scripture", "readalong:scripture/bom/sebom/31103", "text:scripture/bom"));
        assertEquals("", KeepChoices.textWhole("scripture", "readalong:scripture/bom/sebom/31103", "text:scripture/bom/alma/x"));
        assertEquals("text:scripture/dc/dc", KeepChoices.textWhole("scripture", "readalong:scripture/dc/rex/1", "text:scripture/dc/dc"));
    }
}
