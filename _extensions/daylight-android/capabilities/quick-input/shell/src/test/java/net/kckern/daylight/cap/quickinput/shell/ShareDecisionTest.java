package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ShareDecisionTest {
    private static final String YT = "https://youtu.be/dQw4w9WgXcQ";

    @Test public void aCastableVideoGoesToScreens() {
        assertEquals(ShareDecision.Route.SCREENS, ShareDecision.of(Boolean.TRUE, false, YT));
    }

    @Test public void aNonCastableTextGoesToTheJournalOnly() {
        assertEquals(ShareDecision.Route.JOURNAL, ShareDecision.of(Boolean.FALSE, false, "https://example.com/article"));
        assertEquals(ShareDecision.Route.JOURNAL, ShareDecision.of(Boolean.FALSE, false, "buy milk"));
    }

    @Test public void whileThePreviewLoadsNothingIsDecidedYet() {
        assertEquals(ShareDecision.Route.UNDECIDED, ShareDecision.of(null, true, YT));
    }

    @Test public void aFailedPreviewWithAYouTubeLinkStillGoesToScreens() {
        assertEquals(ShareDecision.Route.SCREENS, ShareDecision.of(null, false, "Look " + YT));
        assertEquals(ShareDecision.Route.SCREENS, ShareDecision.of(null, false, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
    }

    @Test public void aFailedPreviewWithAnythingElseOffersTheJournal() {
        assertEquals(ShareDecision.Route.JOURNAL, ShareDecision.of(null, false, "https://example.com/a"));
        assertEquals(ShareDecision.Route.JOURNAL, ShareDecision.of(null, false, "remember this"));
    }

    @Test public void theCardNeverShowsABareLongLink() {
        assertEquals("example.com", ShareDecision.cardTitle(null, "https://example.com/a/very/long/path?x=1&y=2"));
        assertEquals("A page", ShareDecision.cardTitle("A page", "https://example.com/x"));
        assertEquals("buy milk", ShareDecision.cardTitle(null, "buy milk\nand eggs"));
        assertEquals("example.com", ShareDecision.cardTitle("  ", "https://www.example.com/x"));
    }

    @Test public void theWordsOfTheJournalSave() {
        assertEquals("Save to Journal", ShareDecision.saveWords("Journal"));
        assertEquals("Saved to Journal", ShareDecision.savedWords("Journal"));
        assertEquals("Couldn’t save to Journal · Try again", ShareDecision.failedWords("Journal"));
    }

    @Test public void anUnavailableJournalSaysTryAgainLater() {
        assertEquals("Couldn\u2019t save to Journal \u00b7 Try again later", ShareDecision.failedWords("Journal", "unavailable"));
        assertEquals("Couldn\u2019t save to Journal \u00b7 Try again", ShareDecision.failedWords("Journal", "other"));
    }

    @Test public void theJournalsLimitAndANotBoundDeviceHavePlainWords() {
        assertEquals("Journal\u2019s daily limit reached \u00b7 Try again later", ShareDecision.failedWords("Journal", "daily_limit"));
        assertEquals("This phone can\u2019t save to the Journal", ShareDecision.failedWords("Journal", "device_not_allowed"));
    }
}
