package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ShareQuickstartTest {
    private static ShareJobState after(ShareJobState s, String job) throws Exception {
        return s.next(new JSONObject("{\"ok\":true,\"result\":\"ok\",\"job\":" + job + "}"), 1000);
    }

    @Test public void aQuickstartShareReadsStartingOnTheScreenWithNoPercentage() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4,\"quickstart\":true,\"fileReady\":false}");
        assertTrue(s.quickstart);
        assertEquals("Starting on Office\u2026", ShareWords.line(s, false, "Office"));
        assertEquals("Starting\u2026", ShareWords.line(s, true, "This phone"));
        assertEquals("no bar progress to fake", 0f, ScreenShareLanding.fraction(s), 0f);
    }

    @Test public void streamingAQuickstartIsStillStartingAndFileReadyChangesNothing() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false}");
        assertEquals("Starting on Office\u2026", ShareWords.line(s, false, "Office"));
        ShareJobState later = after(s, "{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":true}");
        assertEquals(ShareWords.line(s, false, "Office"), ShareWords.line(later, false, "Office"));
        assertEquals(s.kind, later.kind);
    }

    @Test public void anOrdinaryShareStillShowsItsDownload() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"progress\":0.4}");
        assertFalse(s.quickstart);
        assertEquals("Getting the video \u00b7 40%", ShareWords.line(s, false, "Office"));
    }

    @Test public void quickstartIsKeptOnceSeen() throws Exception {
        ShareJobState s = after(ShareJobState.start(), "{\"state\":\"downloading\",\"quickstart\":true}");
        ShareJobState again = after(s, "{\"state\":\"downloading\",\"progress\":0.2}");
        assertTrue(again.quickstart);
    }
}
