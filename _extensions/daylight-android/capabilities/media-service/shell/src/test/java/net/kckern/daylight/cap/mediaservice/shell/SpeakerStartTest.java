package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import net.kckern.daylight.shellkit.SpeakerWidgetState.Phase;

import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/** A speaker widget's start with no window: the same steps as Now playing's, said on the card. */
public class SpeakerStartTest {
    private static final String LIST = "[{\"id\":\"speaker-grey\",\"name\":\"Bedroom Bulb Speaker\",\"type\":\"speaker\"},"
            + "{\"id\":\"speaker-white\",\"name\":\"White musiCozy Headband\",\"type\":\"speaker\"}]";

    @Test public void aSpeakerNoLongerListedIsGoneAndAnUnknownListIsNot() throws Exception {
        assertEquals(Boolean.TRUE, SpeakerStart.listed(LIST, "speaker-grey"));
        assertEquals("gone: the card says so and nothing is sent", Boolean.FALSE, SpeakerStart.listed(LIST, "speaker-red"));
        assertNull("no list: not known", SpeakerStart.listed("", "speaker-grey"));
        assertNull("an empty list is not trusted", SpeakerStart.listed("[]", "speaker-grey"));
        assertNull("unreadable", SpeakerStart.listed("nope", "speaker-grey"));
        String items = SpeakerStart.items("{\"ok\":true,\"items\":" + LIST + "}");
        assertEquals(Boolean.TRUE, SpeakerStart.listed(items, "speaker-white"));
        assertEquals(2, new org.json.JSONArray(items).length());
        assertNull(SpeakerStart.items("{\"ok\":false,\"error\":\"unreachable\"}"));
    }

    @Test public void aBusyOrUncheckedSpeakerGetsNothingSentAndTheCardSaysWhy() {
        assertEquals(Phase.BUSY, SpeakerStart.phaseFor(SpeakerBusy.Decision.OFFER_BUSY));
        assertEquals(Phase.UNCHECKED, SpeakerStart.phaseFor(SpeakerBusy.Decision.OFFER_UNCHECKED));
        assertEquals(Phase.REFUSED, SpeakerStart.phaseFor(SpeakerBusy.Decision.UNREACHABLE));
    }

    @Test public void aRefusedLoadSaysTheBackendsSentence() throws Exception {
        assertEquals("", SpeakerStart.refusal(new JSONObject("{\"accepted\":true}"), "Bedroom Bulb Speaker"));
        assertEquals("Bedroom Bulb Speaker is off.", SpeakerStart.refusal(new JSONObject(
                "{\"accepted\":false,\"status\":409,\"code\":\"DEVICE_OFF\",\"message\":\"Bedroom Bulb Speaker is off.\"}"), "Bedroom Bulb Speaker"));
        assertEquals("Bedroom Bulb Speaker has not answered yet",
                SpeakerStart.refusal(new JSONObject("{\"accepted\":false,\"code\":\"no_answer\"}"), "Bedroom Bulb Speaker"));
        assertEquals("no code shown", "Bedroom Bulb Speaker couldn't start it",
                SpeakerStart.refusal(new JSONObject("{\"accepted\":false,\"status\":502,\"code\":\"UNSUPPORTED\",\"error\":\"UNSUPPORTED\"}"),
                        "Bedroom Bulb Speaker"));
        assertEquals("Can't reach home", SpeakerStart.refusal(null, "Bedroom Bulb Speaker"));
    }

    @Test public void startingLastsUntilTheSpeakerReportsPlayingOrTimeIsUp() throws Exception {
        ScreenSnapshot playing = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:1\"},\"queue\":{\"items\":[{\"queueItemId\":\"a\",\"contentId\":\"plex:1\"}],\"currentIndex\":0}}}"));
        ScreenSnapshot loading = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"loading\","
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"));
        assertTrue(SpeakerStart.playing(playing));
        assertFalse(SpeakerStart.playing(loading));
        assertFalse(SpeakerStart.playing(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":204}"))));
        assertFalse(SpeakerStart.playing(null));
        assertEquals(Phase.STARTING, SpeakerStart.afterSend(false, 18_000));
        assertEquals(Phase.PLAYING, SpeakerStart.afterSend(true, 18_000));
        assertEquals(Phase.TIMEOUT, SpeakerStart.afterSend(false, 60_000));
    }

    @Test public void onlyAListOnADeviceIsStarted() {
        assertEquals("plex:440630", SpeakerStart.listId("c:plex:440630"));
        assertNull(SpeakerStart.listId("p:plex:1"));
        assertNull(SpeakerStart.listId(null));
        assertTrue(SpeakerStart.validDevice("speaker-grey"));
        assertFalse(SpeakerStart.validDevice("fleet:speaker-grey"));
        assertFalse(SpeakerStart.validDevice(""));
    }

    @Test public void theFreshListIsAskedFirstAndTheCacheOnlyWhenItDoesNotAnswer() {
        String stale = "[{\"id\":\"speaker-white\",\"name\":\"10-SYNC Speaker\",\"type\":\"speaker\"}]";
        assertFalse("listed fresh, though the cache lacks it", SpeakerStart.gone(LIST, stale, "speaker-grey"));
        assertTrue("gone from the fresh list, though the cache still has it", SpeakerStart.gone(
                "[{\"id\":\"speaker-grey\",\"name\":\"G\",\"type\":\"speaker\"}]", stale, "speaker-white"));
        assertTrue("no answer: the cache decides", SpeakerStart.gone(null, stale, "speaker-grey"));
        assertFalse(SpeakerStart.gone(null, stale, "speaker-white"));
        assertFalse("no list at all: not known, not gone", SpeakerStart.gone(null, "", "speaker-grey"));
        assertEquals(2_000, SpeakerStart.LIST_MS);
    }

    @Test public void aTapOnACardThatSaysThisListPlaysRestartsNothing() {
        assertTrue(SpeakerStart.alreadyPlayingOwn(true, SpeakerBusy.Decision.OFFER_BUSY));
        assertFalse("a free speaker gets the start", SpeakerStart.alreadyPlayingOwn(true, SpeakerBusy.Decision.SEND));
        assertFalse("not checked: the card says so", SpeakerStart.alreadyPlayingOwn(true, SpeakerBusy.Decision.OFFER_UNCHECKED));
        assertFalse("a plain card: busy is someone else's", SpeakerStart.alreadyPlayingOwn(false, SpeakerBusy.Decision.OFFER_BUSY));
    }

    @Test public void onlyARealReadClearsAPlayingCard() throws Exception {
        assertTrue(SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":204}"))));
        assertTrue(SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":503}"))));
        assertTrue(SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"ended\","
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"))));
        assertFalse("no answer yet", SpeakerStart.stopped(ScreenSnapshot.unreachable()));
        assertFalse(SpeakerStart.stopped(null));
        assertFalse("a backend error", SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":500}"))));
        assertFalse("paused", SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"paused\","
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"))));
        assertFalse("no state", SpeakerStart.stopped(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{"
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"))));
    }

    @Test public void theNoticeWaitsForTheRemotesNotificationThenSaysWhyNot() {
        long since = 1_000;
        assertEquals(SpeakerStart.Handoff.WAIT, SpeakerStart.handoff(false, 0, since, since + 1_000));
        assertEquals(SpeakerStart.Handoff.DONE, SpeakerStart.handoff(true, 0, since, since + 1_000));
        assertEquals(SpeakerStart.Handoff.FAILED_REFUSED, SpeakerStart.handoff(false, since + 500, since, since + 1_000));
        assertEquals("an old refusal is not this one", SpeakerStart.Handoff.WAIT, SpeakerStart.handoff(false, since - 1, since, since + 1_000));
        assertEquals(SpeakerStart.Handoff.FAILED_TIMEOUT, SpeakerStart.handoff(false, 0, since, since + SpeakerStart.HANDOFF_MS));
    }

    private static ScreenSnapshot state(String state) throws Exception {
        return ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"" + state + "\","
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"));
    }

    @Test public void theStandInGoesAfterThreeReadsWithNoAnswer() throws Exception {
        SpeakerStart.StandIn s = new SpeakerStart.StandIn();
        assertEquals(SpeakerStart.StandIn.Step.KEEP, s.read(null, 0));
        assertEquals(SpeakerStart.StandIn.Step.KEEP, s.read(ScreenSnapshot.unreachable(), 10_000));
        assertEquals("home unreachable never keeps it for ever", SpeakerStart.StandIn.Step.END_UNANSWERED,
                s.read(ScreenSnapshot.unreachable(), 20_000));
        SpeakerStart.StandIn t = new SpeakerStart.StandIn();
        t.read(null, 0);
        t.read(null, 0);
        t.read(state("playing"), 0);
        assertEquals("an answer resets the count", SpeakerStart.StandIn.Step.KEEP, t.read(null, 0));
    }

    @Test public void aSpeakerStuckLoadingEndsTheStandInLikePaused() throws Exception {
        SpeakerStart.StandIn s = new SpeakerStart.StandIn();
        assertEquals(SpeakerStart.StandIn.Step.KEEP, s.read(state("loading"), 0));
        assertEquals(SpeakerStart.StandIn.Step.KEEP, s.read(state("loading"), SpeakerStart.StandIn.PAUSED_MAX_MS - 1));
        assertEquals("a hub stuck loading never keeps the notice for ever", SpeakerStart.StandIn.Step.END_PAUSED,
                s.read(state("loading"), SpeakerStart.StandIn.PAUSED_MAX_MS));
        SpeakerStart.StandIn p = new SpeakerStart.StandIn();
        p.read(state("loading"), 0);
        assertEquals("playing restarts the clock", SpeakerStart.StandIn.Step.KEEP, p.read(state("playing"), 1));
        assertEquals(SpeakerStart.StandIn.Step.KEEP, p.read(state("loading"), SpeakerStart.StandIn.PAUSED_MAX_MS));
    }

    @Test public void theStandInGoesWhenTheSpeakerStopsAndStaysWhilePaused() throws Exception {
        SpeakerStart.StandIn s = new SpeakerStart.StandIn();
        assertEquals(SpeakerStart.StandIn.Step.KEEP, s.read(state("ended"), 0));
        assertEquals(SpeakerStart.StandIn.Step.END_STOPPED, s.read(state("ended"), 10_000));
        SpeakerStart.StandIn p = new SpeakerStart.StandIn();
        assertEquals(SpeakerStart.StandIn.Step.KEEP, p.read(state("paused"), 0));
        assertTrue(p.paused);
        assertEquals("paused is not stopped", SpeakerStart.StandIn.Step.KEEP, p.read(state("paused"), 9 * 60_000));
        assertEquals("left paused ten minutes", SpeakerStart.StandIn.Step.END_PAUSED, p.read(state("paused"), 10 * 60_000));
        SpeakerStart.StandIn r = new SpeakerStart.StandIn();
        r.read(state("paused"), 0);
        r.read(state("playing"), 5 * 60_000);
        assertFalse(r.paused);
        assertEquals("resumed: the paused clock starts again", SpeakerStart.StandIn.Step.KEEP, r.read(state("paused"), 14 * 60_000));
    }

    @Test public void theStandInsButtonNeedsTheRemoteAndFollowsPause() {
        assertEquals(SpeakerStart.Button.NONE, SpeakerStart.button(false, false));
        assertEquals(SpeakerStart.Button.NONE, SpeakerStart.button(false, true));
        assertEquals(SpeakerStart.Button.PAUSE, SpeakerStart.button(true, false));
        assertEquals("a Resume after a Pause", SpeakerStart.Button.PLAY, SpeakerStart.button(true, true));
    }

    @Test public void theNoticeIsAlwaysWhatIsUnderWayNow() {
        assertEquals(SpeakerStart.Notice.NEWEST_START, SpeakerStart.noticeFor(true, true, true));
        assertEquals(SpeakerStart.Notice.STAND_IN, SpeakerStart.noticeFor(false, true, true));
        assertEquals(SpeakerStart.Notice.HOLD_STARTING, SpeakerStart.noticeFor(false, true, false));
        assertEquals(SpeakerStart.Notice.NONE, SpeakerStart.noticeFor(false, false, false));
        assertFalse("a hold keeps the service", SpeakerStart.mayStop(0, true));
        assertFalse(SpeakerStart.mayStop(1, false));
        assertTrue(SpeakerStart.mayStop(0, false));
    }

    /** A new hold replacing an old one must not drop the notice or stop the service under it. */
    @Test public void replacingAHoldLeavesTheNoticeAndTheService() throws Exception {
        String src = new String(Files.readAllBytes(Paths.get(
                "src/main/java/net/kckern/daylight/cap/mediaservice/shell/SpeakerStartService.java")), StandardCharsets.UTF_8);
        int at = src.indexOf("private void handOff(");
        String handOff = src.substring(at, src.indexOf("private void stepHold(", at));
        assertTrue(handOff, handOff.contains("endHold(\"replaced\", false)"));
        int end = src.indexOf("private void endHold(String why, boolean settle)");
        String body = src.substring(end, src.indexOf("// ── the notice", end));
        assertTrue(body.indexOf("if (!settle) return;") < body.indexOf("restoreNotice();"));
    }

    /** The widgets shell names these by string (WidgetTarget); they must stay the same words. */
    @Test public void theWidgetsTapKeysAreTheseExtras() {
        assertEquals("net.kckern.daylight.cap.mediaservice.shell.SpeakerStartService", SpeakerStartService.class.getName());
        assertEquals("net.kckern.daylight.action.SPEAKER_WIDGET", SpeakerStart.ACTION);
        assertEquals("widget", SpeakerStart.EXTRA_WIDGET);
        assertEquals("target", SpeakerStart.EXTRA_DEVICE);
        assertEquals("targetName", SpeakerStart.EXTRA_NAME);
        assertEquals("starting.id", SpeakerStart.EXTRA_LIST);
        assertEquals("starting.title", SpeakerStart.EXTRA_TITLE);
        assertEquals("starting.shuffle", SpeakerStart.EXTRA_SHUFFLE);
        assertEquals("starting.art", SpeakerStart.EXTRA_ART);
    }

    @Test public void theServiceIsAPrivateForegroundService() throws Exception {
        String manifest = new String(Files.readAllBytes(Paths.get("src/main/AndroidManifest.xml")), StandardCharsets.UTF_8);
        int at = manifest.indexOf("shell.SpeakerStartService\"");
        assertTrue(at > 0);
        String tag = manifest.substring(at, manifest.indexOf("/>", at));
        assertTrue(tag, tag.contains("android:exported=\"false\""));
        assertTrue(tag, tag.contains("android:foregroundServiceType=\"mediaPlayback\""));
    }
}
