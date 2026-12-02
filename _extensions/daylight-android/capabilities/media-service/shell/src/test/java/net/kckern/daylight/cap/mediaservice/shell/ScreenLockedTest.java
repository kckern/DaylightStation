package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import androidx.media3.common.Player;

import org.json.JSONObject;
import org.junit.Test;

/** A hub speaker's config.locked: the remote offers only what the target takes, and says the server's words. */
public class ScreenLockedTest {
    /** A playback-hub speaker's session as the backend serves it: no playbackRate, config.locked. */
    private static final String SPEAKER = "{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
            + "\"currentItem\":{\"contentId\":\"plex:101\",\"title\":\"One\",\"duration\":200},\"position\":12,"
            + "\"queue\":{\"items\":[{\"queueItemId\":\"hub:2:0\",\"contentId\":\"plex:101\",\"title\":\"One\"},"
            + "{\"queueItemId\":\"hub:2:1\",\"contentId\":\"plex:102\",\"title\":\"Two\"}],\"currentIndex\":0},"
            + "\"config\":{\"volume\":40,\"shuffle\":false,\"repeat\":\"off\","
            + "\"locked\":[\"shuffle\",\"repeat\",\"queueEdit\",\"rate\",\"subtitles\",\"input\"]}}}";
    /** The same queue on a screen: no locked list, a rate. */
    private static final String SCREEN = SPEAKER.replace(
            "\"locked\":[\"shuffle\",\"repeat\",\"queueEdit\",\"rate\",\"subtitles\",\"input\"]", "\"playbackRate\":1");

    @Test public void lockedIsParsedAndAbsentIsEmpty() throws Exception {
        ScreenSnapshot speaker = ScreenSnapshot.parse(new JSONObject(SPEAKER));
        assertEquals(6, speaker.locked.size());
        assertTrue(speaker.locks("queueEdit"));
        assertTrue(speaker.locks("input"));
        ScreenSnapshot screen = ScreenSnapshot.parse(new JSONObject(SCREEN));
        assertTrue(screen.locked.isEmpty());
        assertFalse(screen.locks("shuffle"));
    }

    @Test public void anInvalidLockedListIsEmpty() throws Exception {
        assertTrue(ScreenSnapshot.locked(new JSONObject("{\"locked\":\"shuffle\"}")).isEmpty());
        assertTrue(ScreenSnapshot.locked(new JSONObject("{\"locked\":[1,null,\"\"]}")).isEmpty());
        assertEquals(java.util.Set.of("rate"), ScreenSnapshot.locked(new JSONObject("{\"locked\":[\"rate\",3]}")));
        assertTrue(ScreenSnapshot.locked(null).isEmpty());
        try {
            ScreenSnapshot.locked(new JSONObject("{\"locked\":[\"rate\"]}")).add("x");
            fail("the set is immutable");
        } catch (UnsupportedOperationException expected) { /* immutable */ }
    }

    @Test public void aLockedSpeakerOffersNoShuffleRepeatEditOrSpeedButStillJumps() throws Exception {
        java.util.Set<Integer> c = ScreenPlayer.commandsFor(ScreenSnapshot.parse(new JSONObject(SPEAKER)), true);
        assertFalse(c.contains(Player.COMMAND_SET_SHUFFLE_MODE));
        assertFalse(c.contains(Player.COMMAND_SET_REPEAT_MODE));
        assertFalse(c.contains(Player.COMMAND_CHANGE_MEDIA_ITEMS));
        assertFalse(c.contains(Player.COMMAND_SET_SPEED_AND_PITCH));
        assertTrue("a queue tap still jumps", c.contains(Player.COMMAND_SEEK_TO_MEDIA_ITEM));
        assertTrue(c.contains(Player.COMMAND_PLAY_PAUSE));
        assertTrue(c.contains(Player.COMMAND_SEEK_TO_NEXT));
        assertTrue(c.contains(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM));
        assertTrue(c.contains(Player.COMMAND_SET_DEVICE_VOLUME));
    }

    @Test public void aScreenIsUnchanged() throws Exception {
        java.util.Set<Integer> c = ScreenPlayer.commandsFor(ScreenSnapshot.parse(new JSONObject(SCREEN)), true);
        assertTrue(c.contains(Player.COMMAND_SET_SHUFFLE_MODE));
        assertTrue(c.contains(Player.COMMAND_SET_REPEAT_MODE));
        assertTrue(c.contains(Player.COMMAND_CHANGE_MEDIA_ITEMS));
        assertTrue(c.contains(Player.COMMAND_SET_SPEED_AND_PITCH));
        assertTrue(c.contains(Player.COMMAND_SEEK_TO_MEDIA_ITEM));
    }

    @Test public void onlyTheLockedControlsGo() throws Exception {
        java.util.Set<Integer> c = ScreenPlayer.commandsFor(ScreenSnapshot.parse(new JSONObject(
                SCREEN.replace("\"playbackRate\":1", "\"playbackRate\":1,\"locked\":[\"shuffle\"]"))), true);
        assertFalse(c.contains(Player.COMMAND_SET_SHUFFLE_MODE));
        assertTrue(c.contains(Player.COMMAND_SET_REPEAT_MODE));
        assertTrue(c.contains(Player.COMMAND_CHANGE_MEDIA_ITEMS));
        assertTrue(c.contains(Player.COMMAND_SET_SPEED_AND_PITCH));
    }

    @Test public void nothingIsOfferedWhileReadsFail() throws Exception {
        java.util.Set<Integer> c = ScreenPlayer.commandsFor(ScreenSnapshot.parse(new JSONObject(SCREEN)), false);
        assertFalse(c.contains(Player.COMMAND_PLAY_PAUSE));
        assertTrue(c.contains(Player.COMMAND_GET_TIMELINE));
    }

    @Test public void theLockedWordsAreSortedForTheSessionExtras() {
        assertEquals("input,queueEdit,shuffle", ScreenPlayer.lockedWords(java.util.Set.of("shuffle", "input", "queueEdit")));
        assertEquals("", ScreenPlayer.lockedWords(java.util.Collections.emptySet()));
    }

    @Test public void theDpadNeedsARemoteThatTakesInput() {
        assertFalse(NowPlayingActivity.padOffered(false, ""));
        assertTrue(NowPlayingActivity.padOffered(true, ""));
        assertTrue(NowPlayingActivity.padOffered(true, null));
        assertTrue(NowPlayingActivity.padOffered(true, "queueEdit,shuffle"));
        assertFalse(NowPlayingActivity.padOffered(true, "input,queueEdit"));
        assertFalse(NowPlayingActivity.padOffered(true, "queueEdit,input"));
    }

    // ── the server's words ───────────────────────────────────────────────────

    @Test public void aMessageOrASpeakersUnsupportedErrorShows() throws Exception {
        assertEquals("Speakers cannot shuffle.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"code\":\"UNSUPPORTED\",\"error\":\"Speakers cannot shuffle.\"}"), "Bedroom"));
        assertEquals("message wins over error", "Not on a speaker.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"code\":\"UNSUPPORTED\",\"error\":\"Speakers cannot shuffle.\",\"message\":\"Not on a speaker.\"}"), "Bedroom"));
        assertEquals("a message shows at any status", "The hub is restarting.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":500,\"accepted\":false,\"message\":\"The hub is restarting.\"}"), "Bedroom"));
        String longWords = "word ".repeat(80);
        assertEquals(200, ScreenPlayer.commandLine(new JSONObject().put("ok", true).put("status", 422).put("accepted", false)
                .put("message", longWords), "Bedroom").length());
    }

    /** The backend's technical error strings (buildErrorBody's error, raw err.message) never reach the status line. */
    @Test public void technicalErrorsNeverShow() throws Exception {
        String[][] cases = {
            { "502", "DEVICE_REFUSED", "Timeout waiting for ack", "Not confirmed by Bedroom" },
            { "502", "", "Command failed", "Not confirmed by Bedroom" },
            { "503", "", "eventBus lacks subscribePattern", "Not confirmed by Bedroom" },
            { "502", "PUBLISH_FAILED", "publish failed", "Not confirmed by Bedroom" },
            { "409", "", "Command failed", "Bedroom is off" },
            { "422", "BAD_REQUEST", "ECONNRESET socket hang up", "Not confirmed by Bedroom" },
        };
        for (String[] c : cases) {
            JSONObject reply = new JSONObject().put("ok", true).put("status", Integer.parseInt(c[0])).put("accepted", false)
                    .put("code", c[1]).put("error", c[2]);
            assertEquals(c[2], c[3], ScreenPlayer.commandLine(reply, "Bedroom"));
        }
        assertEquals("Could not send that to Bedroom", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":false,\"error\":\"Command failed\"}"), "Bedroom"));
        assertEquals("", ScreenPlayer.sentence(new JSONObject("{\"code\":\"load\",\"error\":\"superseded by a newer load\"}")));
    }

    @Test public void onlyHumanWordsAreASentence() throws Exception {
        assertEquals("", ScreenPlayer.sentence(null));
        assertEquals("", ScreenPlayer.sentence(new JSONObject("{\"error\":\"Timeout waiting for ack\"}")));
        assertEquals("", ScreenPlayer.sentence(new JSONObject("{\"code\":\"UNSUPPORTED\",\"error\":\"UNSUPPORTED\"}")));
        assertEquals("Shown.", ScreenPlayer.sentence(new JSONObject("{\"message\":\" Shown. \"}")));
        assertEquals("Shown.", ScreenPlayer.sentence(new JSONObject("{\"code\":\"UNSUPPORTED\",\"error\":\"Shown.\"}")));
        assertEquals("Shown.", ScreenPlayer.sentence(new JSONObject("{\"code\":\"load\",\"refusal\":\"HUB_BUSY\",\"error\":\"Shown.\"}")));
    }

    @Test public void theSpecificLinesStay() throws Exception {
        assertEquals("Bedroom isn’t playing anything", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":502,\"accepted\":false,\"code\":\"PLAYBACK_OWNER_UNAVAILABLE\",\"error\":\"Nothing is playing on the speaker.\"}"), "Bedroom"));
        assertEquals("Bedroom is off", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":409,\"accepted\":false,\"code\":\"DEVICE_OFFLINE\",\"error\":\"The hub is offline.\"}"), "Bedroom"));
        assertEquals("", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":409,\"accepted\":false,\"code\":\"IDEMPOTENCY_CONFLICT\",\"error\":\"Already sent once.\"}"), "Bedroom"));
        assertEquals("Bedroom is not on", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":404,\"accepted\":false,\"code\":\"DEVICE_NOT_FOUND\",\"error\":\"No such device here.\"}"), "Bedroom"));
        assertEquals("Can't reach home", ScreenPlayer.commandLine(new JSONObject("{\"ok\":false,\"error\":\"unreachable\"}"), "Bedroom"));
        assertEquals("", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":200,\"accepted\":true,\"error\":\"Not used here.\"}"), "Bedroom"));
    }

    @Test public void aRefusedStartSaysTheLoadsSentence() throws Exception {
        assertEquals("", NowPlayingActivity.startLine(new JSONObject("{\"accepted\":true}"), "Bedroom"));
        assertEquals("Bedroom has not answered yet", NowPlayingActivity.startLine(
                new JSONObject("{\"accepted\":false,\"code\":\"no_answer\",\"error\":\"\"}"), "Bedroom"));
        assertEquals("The speaker hub is busy with another speaker.", NowPlayingActivity.startLine(new JSONObject(
                "{\"accepted\":false,\"code\":\"load\",\"refusal\":\"HUB_BUSY\",\"error\":\"The speaker hub is busy with another speaker.\"}"), "Bedroom"));
        assertEquals("Bedroom could not start it", NowPlayingActivity.startLine(
                new JSONObject("{\"accepted\":false,\"code\":\"load\",\"error\":\"\"}"), "Bedroom"));
        assertEquals("a load's technical error is not shown", "Bedroom could not start it", NowPlayingActivity.startLine(
                new JSONObject("{\"accepted\":false,\"code\":\"load\",\"error\":\"superseded by a newer load\"}"), "Bedroom"));
        assertEquals("Bedroom could not start it", NowPlayingActivity.startLine(
                new JSONObject("{\"accepted\":false,\"code\":\"load\",\"error\":\"Timeout waiting for ack\"}"), "Bedroom"));
    }
}
