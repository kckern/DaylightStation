package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ItemStartingFrameTest {
    private static final String I3 = "share:pl-1a2b3c4d:2";
    private static final String I4 = "share:pl-1a2b3c4d:3";

    private static JSONObject reply(String job) throws Exception {
        return new JSONObject("{\"ok\":true,\"result\":\"ok\",\"job\":" + job + "}");
    }

    @Test public void aSkipToAnItemNotPlayingYetShowsItsFrame() {
        ItemStartingFrame f = new ItemStartingFrame();
        assertTrue(f.onPlayer(I3, false, true, 0));
        assertEquals("pl-1a2b3c4d", f.pollPlaylist());
        assertEquals("the status op follows this item", "pl-1a2b3c4d:2", f.heldContentId());
    }

    @Test public void theFrameDropsWhenThePositionAdvancesWhilePlaying() {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        assertTrue("playing but not advanced yet", f.onPlayer(I3, true, false, 400));
        assertFalse(f.onPlayer(I3, true, false, ItemStartingFrame.LAND_MS));
        assertEquals("", f.pollPlaylist());
    }

    @Test public void aLandedItemsFrameDoesNotComeBackOnAPauseAndLoad() {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onPlayer(I3, true, false, 5000);
        assertFalse(f.onPlayer(I3, false, true, 5000));
        assertFalse(f.onPlayer(I3, false, true, 5200));
    }

    @Test public void aDifferentItemStartsANewFrame() {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onPlayer(I3, true, false, 5000);
        assertTrue(f.onPlayer(I4, false, true, 0));
        assertEquals("pl-1a2b3c4d:3", f.heldContentId());
    }

    @Test public void anItemChangeBeforeLandingReplacesTheFrameAndResetsItsJob() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onReply(reply("{\"state\":\"downloading\",\"progress\":0.6,\"playlist\":{\"index\":2,\"count\":24,\"title\":\"Piano\"}}"), 1000);
        assertTrue(f.fraction() > 0.5f);
        f.onPlayer(I4, false, true, 0);
        assertEquals("the new item starts from nothing", 0f, f.fraction(), 0f);
    }

    @Test public void anItemOfNoPlaylistShowsNoFrame() {
        ItemStartingFrame f = new ItemStartingFrame();
        assertFalse(f.onPlayer("plex:123", false, true, 0));
        assertFalse(f.onPlayer("share:s0123456789ab", false, true, 0));
        assertFalse(f.onPlayer(null, false, true, 0));
        assertEquals("", f.pollPlaylist());
    }

    @Test public void theWordsFollowTheJobAndNameThePlaylistPlace() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onReply(reply("{\"state\":\"downloading\",\"progress\":0.4,\"playlist\":{\"index\":2,\"count\":24,\"title\":\"Piano lessons\"}}"), 1000);
        assertEquals("Getting the video · 40%\n3 of 24 · Piano lessons", f.words("Office"));
        assertEquals(0.4f, f.fraction(), 0.001f);
    }

    @Test public void aQuickstartItemReadsStartingOnTheScreenWithNoPercentage() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onReply(reply("{\"state\":\"downloading\",\"progress\":0,\"quickstart\":true,\"playlist\":{\"index\":2,\"count\":24,\"title\":\"P\"}}"), 1000);
        assertEquals("Starting on Office…\n3 of 24 · P", f.words("Office"));
        assertEquals(0f, f.fraction(), 0f);
    }

    @Test public void anAnswerWhileNoFrameShowsChangesNothing() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onReply(reply("{\"state\":\"failed\",\"failure\":\"fetch-failed\"}"), 1000);
        assertFalse(f.failed());
        assertEquals("", f.words("Office"));
    }

    @Test public void aFailedJobIsNamedPlainly() throws Exception {
        ItemStartingFrame f = new ItemStartingFrame();
        f.onPlayer(I3, false, true, 0);
        f.onReply(reply("{\"state\":\"failed\",\"failure\":\"fetch-failed\"}"), 1000);
        assertTrue(f.failed());
        assertEquals("Couldn't get that video", f.words("Office"));
    }

    @Test public void theContentIdIsFoundInAMediaIdOfEitherPlayer() {
        assertEquals("share:pl-1a2b3c4d:2", ItemStartingFrame.contentIdOf("share:pl-1a2b3c4d:2"));
        assertEquals("share:pl-1a2b3c4d:2", ItemStartingFrame.contentIdOf("p:share:pl-1a2b3c4d:2|c:share:pl-1a2b3c4d"));
        assertEquals("", ItemStartingFrame.contentIdOf("plex:12"));
        assertEquals("", ItemStartingFrame.contentIdOf(null));
    }
}
