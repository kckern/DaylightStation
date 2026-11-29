package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class SharePlaylistTest {
    private static ShareJobState after(ShareJobState s, String job) throws Exception {
        return s.next(new JSONObject("{\"ok\":true,\"result\":\"ok\",\"job\":" + job + "}"), 1000);
    }

    @Test public void aHandOffAcceptsBothIdFormsOfAPlaylistAndTheSingleFormToo() {
        assertNotNull(ShareStart.of("s0123456789ab", "office", "T", null, null, 0));
        ShareStart p = ShareStart.of("pl-1a2b3c4d", "office", "T", null, null, 0);
        assertNotNull(p);
        assertTrue(p.isPlaylist());
        assertEquals("share:pl-1a2b3c4d", p.contentId());
        ShareStart viaContentId = ShareStart.of("share:pl-1a2b3c4d", "office", "T", null, null, 0);
        assertNotNull(viaContentId);
        assertEquals("pl-1a2b3c4d", viaContentId.jobId);
        assertNull(ShareStart.of("pl-1A2B3C4D", "office", "T", null, null, 0));
        assertNull(ShareStart.of("pl-1a2b3c4", "office", "T", null, null, 0));
        assertNull(ShareStart.of("p-1a2b3c4d", "office", "T", null, null, 0));
        assertFalse(ShareStart.of("s0123456789ab", "office", "T", null, null, 0).isPlaylist());
    }

    @Test public void theFrameFollowsTheCurrentItemsJobAndNamesItsPlace() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.3,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":0,\"count\":24,\"title\":\"Piano lessons\"}}");
        assertEquals("1 of 24 \u00b7 Piano lessons", ShareWords.playlistLine(s));
        assertEquals("1 of 24", ShareWords.playlistPlace(s));
        ShareJobState next = after(s, "{\"state\":\"downloading\",\"progress\":0.1,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":4,\"count\":24,\"title\":\"Piano lessons\"}}");
        assertEquals("5 of 24 \u00b7 Piano lessons", ShareWords.playlistLine(next));
    }

    @Test public void anItemWithNoJobYetIsStartingOnTheScreenWithItsPlace() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0,\"quickstart\":true,\"playlist\":{\"index\":1,\"count\":3,\"title\":\"P\"}}");
        assertEquals("Starting on Office\u2026", ShareWords.line(s, false, "Office"));
        assertEquals("2 of 3 \u00b7 P", ShareWords.playlistLine(s));
    }

    @Test public void aSupersededPlaylistSaysWhichScreenReplacedIt() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"failed\",\"failure\":\"superseded\",\"playlist\":{\"index\":0,\"count\":3,\"title\":\"P\"}}");
        assertEquals(ShareJobState.Kind.FAILED, s.kind);
        assertEquals("superseded", s.failure);
        assertEquals("Replaced by a newer share on Office", ShareWords.failure("superseded", "Office"));
    }

    @Test public void oneVideoHasNoPlaylistLine() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4}");
        assertEquals("", ShareWords.playlistLine(s));
    }

    @Test public void thePlaylistPlaceIsKeptWhenALaterAnswerOmitsIt() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"playlist\":{\"index\":2,\"count\":5,\"title\":\"P\"}}");
        ShareJobState later = after(s, "{\"state\":\"downloading\",\"progress\":0.9}");
        assertEquals("3 of 5 \u00b7 P", ShareWords.playlistLine(later));
    }
}
