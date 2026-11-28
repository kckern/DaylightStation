package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

public class ShareActivityTest {
    @Test public void takesTheSharedTextOrElseTheSubject() {
        assertEquals("Look https://example.com/v", ShareActivity.sharedText("Look https://example.com/v", "Title"));
        assertEquals("Title https://example.com/v", ShareActivity.sharedText("  ", "Title https://example.com/v"));
    }

    @Test public void nothingSharedIsNothingToSend() {
        assertNull(ShareActivity.sharedText(null, null));
        assertNull(ShareActivity.sharedText(" \n ", ""));
    }

    @Test public void keepsTheStartOfTextOverTheIntakesLimit() {
        StringBuilder big = new StringBuilder("https://example.com/v ");
        while (big.length() < 40_000) big.append("word ");
        String kept = ShareActivity.sharedText(big.toString(), null);
        assertNotNull(kept);
        assertTrue(kept.startsWith("https://example.com/v"));
        assertTrue(kept.getBytes(StandardCharsets.UTF_8).length <= TextDraft.MAX_BYTES);
    }

    @Test public void previewsTheFirstLineShort() {
        assertEquals("A title", ShareActivity.preview("A title\nhttps://example.com/v"));
        StringBuilder longLine = new StringBuilder();
        while (longLine.length() < 200) longLine.append('x');
        assertEquals(80, ShareActivity.preview(longLine.toString()).length());
    }

    private static final String LIVE = "{\"ok\":true,\"source\":\"live\",\"destinations\":["
            + "{\"id\":\"phone\",\"target\":\"phone\",\"label\":\"This phone\",\"type\":\"\",\"group\":\"phone\",\"preselected\":false},"
            + "{\"id\":\"share-screen-a\",\"target\":\"screen-a\",\"label\":\"Screen A\",\"type\":\"shield-tv\",\"group\":\"available\",\"preselected\":false},"
            + "{\"id\":\"share-screen-b\",\"target\":\"screen-b\",\"label\":\"Screen B\",\"type\":\"shield-tv\",\"group\":\"available\",\"preselected\":true},"
            + "{\"id\":\"share-screen-c\",\"target\":\"screen-c\",\"label\":\"Screen C\",\"type\":\"\",\"group\":\"off\",\"preselected\":false}]}";

    @Test public void theLiveListKeepsEveryDestinationWithItsGroupAndPreselection() {
        java.util.List<ShareActivity.Target> all = ShareActivity.destinations(LIVE);
        assertEquals(4, all.size());
        assertEquals(ShareActivity.Group.PHONE, all.get(0).group);
        assertEquals(ShareActivity.Group.OFF, all.get(3).group);
        assertTrue(all.get(2).preselected);
        assertFalse(all.get(1).preselected);
        assertEquals("shield-tv", all.get(1).type);
    }

    @Test public void theSheetOffersWhatCanBeQueuedWithThePreselectedOneFirst() {
        java.util.List<ShareActivity.Target> offered = ShareActivity.targets(LIVE);
        assertEquals(3, offered.size());
        assertEquals("share-screen-b", offered.get(0).id);
        assertEquals("share-screen-a", offered.get(1).id);
        assertEquals("off ones follow, still chosen by choice", "share-screen-c", offered.get(2).id);
    }

    @Test public void withThePhoneAloneTheresNothingToQueue() {
        assertTrue(ShareActivity.targets("{\"ok\":true,\"destinations\":[{\"id\":\"phone\",\"label\":\"This phone\",\"group\":\"phone\",\"preselected\":true}]}").isEmpty());
    }

    @Test public void theFirstVersionsAnswerIsStillRead() {
        java.util.List<ShareActivity.Target> old = ShareActivity.targets(
                "{\"ok\":true,\"targets\":[{\"id\":\"share-office-tv\",\"label\":\"Office\"},{\"id\":\"share\",\"label\":\"Share\"}]}");
        assertEquals(2, old.size());
        assertEquals("share-office-tv", old.get(0).id);
        assertEquals(ShareActivity.Group.AVAILABLE, old.get(0).group);
    }

    @Test public void aRefusalOrGarbageIsNoDestination() {
        assertTrue(ShareActivity.targets("{\"ok\":false,\"error\":\"account_unavailable\"}").isEmpty());
        assertTrue(ShareActivity.targets("nope").isEmpty());
        assertTrue(ShareActivity.targets("{\"ok\":true,\"destinations\":[{\"id\":\"BAD ID\",\"label\":\"x\",\"group\":\"available\"}]}").isEmpty());
    }
}
