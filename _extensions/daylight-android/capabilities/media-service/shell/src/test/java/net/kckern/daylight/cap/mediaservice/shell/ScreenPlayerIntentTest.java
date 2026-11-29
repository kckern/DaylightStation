package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ScreenPlayerIntentTest {
    private static ScreenSnapshot with(String kind, String label) throws Exception {
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"paused\",\"position\":5,"
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A\",\"duration\":100},"
                + "\"queue\":{\"items\":[{\"contentId\":\"plex:1\",\"queueItemId\":\"q1\"}],\"currentIndex\":0},"
                + "\"controls\":{\"notes\":[{\"kind\":\"" + kind + "\",\"at\":\"2026-11-28T10:00:00Z\",\"label\":\"" + label + "\"}]}}}"));
    }

    /** Someone else's change is theirs: the actual and who. This phone's own is not an override. */
    @Test public void aNoteBySomeoneElseNamesThemAndOneByThePhoneDoesNot() throws Exception {
        assertEquals("the TV remote", ScreenPlayer.overriddenBy(with("paused", "Paused by the TV remote")));
        assertEquals("", ScreenPlayer.overriddenBy(with("paused", "Paused by Phone")));
        assertEquals("", ScreenPlayer.overriddenBy(with("seeked", "Moved by someone")));
        assertEquals("Automation", ScreenPlayer.overriddenBy(with("replaced", "Replaced by Automation")));
    }

    @Test public void everyIntentsCueIsSaidOncePerGap() {
        assertEquals("Starting", SeekCue.announcement("", "Starting…"));
        assertEquals("Office is still paused", SeekCue.announcement("Starting…", "Office is still paused"));
        assertNull(SeekCue.announcement("Starting…", "Starting…"));
    }
}
