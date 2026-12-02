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

    @Test public void aRefusalWithASentenceShowsTheSentence() throws Exception {
        assertEquals("Speakers cannot shuffle.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"code\":\"UNSUPPORTED\",\"error\":\"Speakers cannot shuffle.\"}"), "Bedroom"));
        assertEquals("message wins over error", "Not on a speaker.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"code\":\"UNSUPPORTED\",\"error\":\"Speakers cannot shuffle.\",\"message\":\"Not on a speaker.\"}"), "Bedroom"));
        assertEquals("The hub is restarting.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":503,\"accepted\":false,\"code\":\"HUB_DOWN\",\"error\":\"The hub is restarting.\"}"), "Bedroom"));
        assertEquals("Bad request body.", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":false,\"error\":\"Bad request body.\"}"), "Bedroom"));
    }

    @Test public void aCodeIsNotASentence() throws Exception {
        assertEquals("Not confirmed by Bedroom", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"code\":\"UNSUPPORTED\",\"error\":\"UNSUPPORTED\"}"), "Bedroom"));
        assertEquals("Not confirmed by Bedroom", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":422,\"accepted\":false,\"error\":\"DEVICE REFUSED\"}"), "Bedroom"));
        assertEquals("a 500 is not one of the refusal statuses", "Not confirmed by Bedroom", ScreenPlayer.commandLine(new JSONObject(
                "{\"ok\":true,\"status\":500,\"accepted\":false,\"error\":\"Something broke here.\"}"), "Bedroom"));
        assertFalse(ScreenPlayer.isSentence("UNSUPPORTED"));
        assertFalse(ScreenPlayer.isSentence("no_ack"));
        assertFalse(ScreenPlayer.isSentence("PLAYBACK OWNER"));
        assertTrue(ScreenPlayer.isSentence("Nothing is playing."));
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
    }
}
