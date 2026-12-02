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

    @Test public void everyStateWithSomethingInHandIsBusy() throws Exception {
        for (String state : new String[] { "playing", "paused", "loading", "buffering", "stalled", "ready", "casting", "" }) {
            assertEquals(state, SpeakerBusy.Decision.OFFER_BUSY, SpeakerBusy.decide(speaker(state, "plex:999")));
        }
        assertEquals("the same list cannot be told apart: offered too", SpeakerBusy.Decision.OFFER_BUSY,
                SpeakerBusy.decide(speaker("playing", "plex:440630")));
    }

    @Test public void anIdleEndedOffOrErroredSpeakerGetsTheStart() throws Exception {
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(speaker("ended", "plex:999")));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(speaker("idle", "plex:999")));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(speaker("error", "plex:999")));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(speaker("stopped", "plex:999")));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":204}"))));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":503}"))));
        assertEquals(SpeakerBusy.Decision.SEND, SpeakerBusy.decide(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":404}"))));
    }

    @Test public void aMissingStateIsOfferedNotSent() throws Exception {
        ScreenSnapshot noState = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{"
                + "\"currentItem\":{\"contentId\":\"plex:9\"},\"queue\":{\"items\":[],\"currentIndex\":-1}}}"));
        assertFalse(noState.stateGiven);
        assertEquals(SpeakerBusy.Decision.OFFER_BUSY, SpeakerBusy.decide(noState));
    }

    @Test public void aReadThatDidNotAnswerIsOfferedNotSent() throws Exception {
        assertEquals("timeout or failure", SpeakerBusy.Decision.OFFER_UNCHECKED, SpeakerBusy.decide(null));
        assertEquals("a backend error", SpeakerBusy.Decision.OFFER_UNCHECKED,
                SpeakerBusy.decide(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":500}"))));
        assertEquals("home unreachable stays an error", SpeakerBusy.Decision.UNREACHABLE,
                SpeakerBusy.decide(ScreenSnapshot.parse(new JSONObject("{\"ok\":false,\"error\":\"unreachable\"}"))));
        assertEquals(5_000, SpeakerBusy.READ_MS);
    }

    @Test public void theWordsAreNeutral() {
        assertEquals("Checking Bedroom Bulb Speaker\u2026", SpeakerBusy.checking("Bedroom Bulb Speaker"));
        assertEquals("Bedroom Bulb Speaker is already playing", SpeakerBusy.line(SpeakerBusy.Decision.OFFER_BUSY, "Bedroom Bulb Speaker"));
        assertEquals("Play 4th of July here", SpeakerBusy.action(SpeakerBusy.Decision.OFFER_BUSY, "4th of July"));
        assertEquals("Couldn't check Bedroom Bulb Speaker", SpeakerBusy.line(SpeakerBusy.Decision.OFFER_UNCHECKED, "Bedroom Bulb Speaker"));
        assertEquals("Play 4th of July there", SpeakerBusy.action(SpeakerBusy.Decision.OFFER_UNCHECKED, "4th of July"));
        assertEquals("Play this playlist here", SpeakerBusy.action(SpeakerBusy.Decision.OFFER_BUSY, ""));
    }

    @Test public void nothingIsSentOnceTheScreenIsGoneStoppedOrMoved() {
        assertTrue(SpeakerBusy.mayAct(false, true, "speaker-grey", "speaker-grey"));
        assertFalse("finishing", SpeakerBusy.mayAct(true, true, "speaker-grey", "speaker-grey"));
        assertFalse("stopped", SpeakerBusy.mayAct(false, false, "speaker-grey", "speaker-grey"));
        assertFalse("another target", SpeakerBusy.mayAct(false, true, "speaker-grey", "local"));
    }

    @Test public void aDoubleTapSendsOneStart() {
        SpeakerBusy.Gate gate = new SpeakerBusy.Gate();
        assertTrue(gate.admit("speaker-grey", "plex:1", 1_000));
        assertFalse("the second tap", gate.admit("speaker-grey", "plex:1", 1_300));
        assertTrue("another list is its own start", gate.admit("speaker-grey", "plex:2", 1_400));
        assertTrue("after the window", gate.admit("speaker-grey", "plex:2", 1_400 + SpeakerBusy.REPEAT_MS));
        gate.done();
        assertTrue("once sent, a new tap is a new start", gate.admit("speaker-grey", "plex:2", 1_400 + SpeakerBusy.REPEAT_MS + 1));
    }

    @Test public void anOfferHoldsTheTapUntilTakenDismissedOrExpired() {
        SpeakerBusy.Gate gate = new SpeakerBusy.Gate();
        assertTrue(gate.admit("speaker-grey", "plex:1", 0));
        gate.hold();
        assertFalse("while the offer is up, past the window", gate.admit("speaker-grey", "plex:1", SpeakerBusy.OFFER_MS));
        gate.done();
        assertTrue("expired or dismissed: a new tap works", gate.admit("speaker-grey", "plex:1", SpeakerBusy.OFFER_MS + 1));
    }

    @Test public void aSpeakerIsKnownByTypeOrIdBeforeItsListArrives() {
        assertTrue(NowPlayingActivity.speakerTarget("speaker", "bedroom"));
        assertTrue(NowPlayingActivity.speakerTarget("", "speaker-grey"));
        assertFalse(NowPlayingActivity.speakerTarget("shield-tv", "livingroom-tv"));
        assertFalse(NowPlayingActivity.speakerTarget("", null));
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
