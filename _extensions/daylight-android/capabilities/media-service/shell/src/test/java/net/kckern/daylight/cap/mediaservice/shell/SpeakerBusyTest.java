package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** A speaker widget's start never replaces what the speaker already plays. */
public class SpeakerBusyTest {
    private static ScreenSnapshot speaker(String state, String contentId) throws Exception {
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"" + state + "\","
                + "\"currentItem\":{\"contentId\":\"" + contentId + "\",\"format\":\"audio\"},\"position\":3,"
                + "\"queue\":{\"items\":[{\"queueItemId\":\"hub:2:0\",\"contentId\":\"" + contentId + "\"}],\"currentIndex\":0},"
                + "\"config\":{\"volume\":40,\"locked\":[\"shuffle\"]}}}"));
    }

    @Test public void aSpeakerPlayingSomethingElseIsInUse() throws Exception {
        assertTrue(SpeakerBusy.inUse(speaker("playing", "plex:999"), "plex:440630"));
        assertTrue(SpeakerBusy.inUse(speaker("paused", "plex:999"), "plex:440630"));
    }

    @Test public void theSameListIsNotInUse() throws Exception {
        assertFalse(SpeakerBusy.inUse(speaker("playing", "plex:440630"), "plex:440630"));
    }

    @Test public void anIdleOffOrStoppedSpeakerIsFree() throws Exception {
        assertFalse(SpeakerBusy.inUse(speaker("ended", "plex:999"), "plex:440630"));
        assertFalse(SpeakerBusy.inUse(speaker("idle", "plex:999"), "plex:440630"));
        assertFalse(SpeakerBusy.inUse(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":204}")), "plex:440630"));
        assertFalse(SpeakerBusy.inUse(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":503}")), "plex:440630"));
        assertFalse(SpeakerBusy.inUse(null, "plex:440630"));
    }

    @Test public void theOfferSaysWhatItWouldDo() {
        assertEquals("Bedroom Bulb Speaker is playing something else", SpeakerBusy.line("Bedroom Bulb Speaker"));
        assertEquals("Play 4th of July here", SpeakerBusy.action("4th of July"));
        assertEquals("Play this playlist here", SpeakerBusy.action(""));
    }

    /** The widgets shell names these by string (WidgetTarget); they must stay the same words. */
    @Test public void theWidgetsHandOverKeysAreTheseExtras() {
        assertEquals("target", NowPlayingActivity.EXTRA_TARGET);
        assertEquals("targetName", Starting.EXTRA_TARGET_NAME);
        assertEquals("starting.play", Starting.EXTRA_PLAY);
        assertEquals("starting.shuffle", Starting.EXTRA_SHUFFLE);
        assertEquals("starting.askIfBusy", Starting.EXTRA_ASK_IF_BUSY);
        assertEquals("starting.id", Starting.EXTRA_ID);
        assertEquals("starting.title", Starting.EXTRA_TITLE);
        assertEquals("starting.subtitle", Starting.EXTRA_SUBTITLE);
        assertEquals("starting.art", Starting.EXTRA_ART);
        assertEquals("net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity", NowPlayingActivity.class.getName());
    }
}
