package net.kckern.daylight.cap.widgets.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.List;
import java.util.Map;

/** A playlist widget's destination: stored with the assignment, drawn as a badge, tapped into Now playing. */
public class WidgetTargetTest {
    private static final String SCREENS = "[{\"id\":\"livingroom-tv\",\"name\":\"Living Room TV\",\"type\":\"shield-tv\"},"
            + "{\"id\":\"speaker-grey\",\"name\":\"Bedroom Bulb Speaker\",\"type\":\"speaker\"},"
            + "{\"id\":\"speaker-red\",\"name\":\"\",\"type\":\"speaker\"},"
            + "{\"id\":\"office-tv\",\"name\":\"Office Screen\",\"type\":\"linux-pc\"}]";

    private PlacementStore storeWithStaged(MemoryPrefs prefs) {
        prefs.values.put(net.kckern.daylight.shellkit.DrivingRadioSettings.STAGED + "plex:440630", "4th of July");
        return new PlacementStore(null, prefs);
    }

    @Test public void aSpeakerAssignmentIsWrittenWithThePlaylist() {
        MemoryPrefs prefs = new MemoryPrefs();
        assertTrue(storeWithStaged(prefs).assignStaged("plex:440630", 7, false, "speaker-grey", "Bedroom Bulb Speaker"));
        assertEquals("c:plex:440630", prefs.getString(ButtonFace.storeKey(7), ""));
        assertEquals("speaker-grey", WidgetTarget.target(prefs, 7));
        assertEquals("Bedroom Bulb Speaker", WidgetTarget.targetName(prefs, 7));
        assertEquals("speaker-grey", prefs.getString("button.7.target", ""));
        assertEquals("Bedroom Bulb Speaker", prefs.getString("button.7.targetName", ""));
    }

    @Test public void aLocalAssignmentKeepsNoDestinationAndReplacesASpeaker() {
        MemoryPrefs prefs = new MemoryPrefs();
        PlacementStore store = storeWithStaged(prefs);
        store.assignStaged("plex:440630", 7, false, "speaker-grey", "Bedroom Bulb Speaker");
        assertTrue(store.assignStaged("plex:440630", 7, true));
        assertEquals(WidgetTarget.LOCAL, WidgetTarget.target(prefs, 7));
        assertFalse(prefs.contains("button.7.target"));
        assertFalse(prefs.contains("button.7.targetName"));
    }

    @Test public void anAssignmentFromBeforeDestinationsIsLocal() {
        MemoryPrefs prefs = new MemoryPrefs();
        prefs.values.put(ButtonFace.storeKey(3), "c:plex:1");
        prefs.values.put(ButtonFace.storeKey(3) + ".label", "Old");
        assertEquals(WidgetTarget.LOCAL, WidgetTarget.target(prefs, 3));
        assertEquals("", WidgetTarget.targetName(prefs, 3));
        prefs.values.put("button.4.target", "local");
        assertEquals(WidgetTarget.LOCAL, WidgetTarget.target(prefs, 4));
    }

    @Test public void deletingAWidgetForgetsItsDestination() {
        MemoryPrefs prefs = new MemoryPrefs();
        storeWithStaged(prefs).assignStaged("plex:440630", 7, false, "speaker-grey", "Bedroom Bulb Speaker");
        WidgetTarget.forget(prefs.edit(), 7).apply();
        for (String key : prefs.values.keySet()) assertFalse(key, key.startsWith("button.7."));
    }

    @Test public void aSpeakerWithNoNameKeepsItsId() {
        MemoryPrefs prefs = new MemoryPrefs();
        WidgetTarget.put(prefs.edit(), 9, "speaker-red", " ").apply();
        assertEquals("speaker-red", WidgetTarget.targetName(prefs, 9));
    }

    @Test public void theChipShowsOnlyWithASpeaker() {
        List<WidgetTarget.Speaker> s = WidgetTarget.speakers(SCREENS);
        assertEquals(2, s.size());
        assertEquals("speaker-grey", s.get(0).id);
        assertEquals("Bedroom Bulb Speaker", s.get(0).name);
        assertEquals("a speaker with no name is listed by id", "speaker-red", s.get(1).name);
        assertTrue(WidgetTarget.chipShown(s));
        assertFalse(WidgetTarget.chipShown(WidgetTarget.speakers("[{\"id\":\"office-tv\",\"name\":\"Office\",\"type\":\"linux-pc\"}]")));
        assertFalse(WidgetTarget.chipShown(WidgetTarget.speakers("")));
        assertFalse(WidgetTarget.chipShown(WidgetTarget.speakers("not json")));
        assertEquals("On this phone ▾", WidgetTarget.chipLabel(""));
        assertEquals("On Bedroom Bulb Speaker ▾", WidgetTarget.chipLabel("Bedroom Bulb Speaker"));
    }

    @Test public void anOffOrNotOnSpeakerIsMarkedOff() throws Exception {
        assertTrue(WidgetTarget.offIn(new org.json.JSONObject("{\"ok\":true,\"status\":503}")));
        assertTrue(WidgetTarget.offIn(new org.json.JSONObject("{\"ok\":true,\"status\":404}")));
        assertFalse(WidgetTarget.offIn(new org.json.JSONObject("{\"ok\":true,\"status\":204}")));
        assertFalse(WidgetTarget.offIn(new org.json.JSONObject("{\"ok\":false}")));
        assertFalse(WidgetTarget.offIn(null));
    }

    @Test public void aSpeakerWidgetHasABadgeAndSaysWhereItPlays() {
        WidgetTarget.Face local = WidgetTarget.face(WidgetTarget.LOCAL, "", "4th of July", "Play playlist");
        assertFalse(local.badge);
        assertEquals("4th of July, Play playlist", local.description);
        WidgetTarget.Face speaker = WidgetTarget.face("speaker-grey", "Bedroom Bulb Speaker", "4th of July", "Play playlist");
        assertTrue(speaker.badge);
        assertEquals("Bedroom", speaker.badgeWord);
        assertTrue(speaker.description, speaker.description.contains("on Bedroom Bulb Speaker"));
        assertEquals("Speaker", WidgetTarget.firstWord(" "));
        assertEquals("Kitchen", WidgetTarget.firstWord("Kitchen"));
    }

    @Test public void aSpeakerTapIsTheBrowseHandOver() {
        assertEquals("net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity", WidgetTarget.NOW_PLAYING);
        Map<String, Object> x = WidgetTarget.handOver("speaker-grey", "Bedroom Bulb Speaker", "plex:440630", "4th of July", false, "https://a/b.jpg");
        assertEquals("speaker-grey", x.get("target"));
        assertEquals("Bedroom Bulb Speaker", x.get("targetName"));
        assertEquals(true, x.get("starting.play"));
        assertEquals(false, x.get("starting.shuffle"));
        assertEquals(true, x.get("starting.askIfBusy"));
        assertEquals("c:plex:440630", x.get("starting.id"));
        assertEquals("4th of July", x.get("starting.title"));
        assertEquals("https://a/b.jpg", x.get("starting.art"));
        assertEquals(true, WidgetTarget.handOver("speaker-grey", "", "plex:1", "", true, null).get("starting.shuffle"));
        assertEquals("speaker-grey", WidgetTarget.handOver("speaker-grey", "", "plex:1", "", true, null).get("targetName"));
    }

    @Test public void onlyADeviceIdIsRemote() {
        assertFalse(WidgetTarget.remote(null));
        assertFalse(WidgetTarget.remote(""));
        assertFalse(WidgetTarget.remote("local"));
        assertTrue(WidgetTarget.remote("speaker-grey"));
        assertEquals("speaker", WidgetTarget.kind("speaker-grey"));
        assertEquals("local", WidgetTarget.kind(""));
    }

    /**
     * The notifications' Now playing intents (DaylightMediaService request code 0,
     * RemoteControlService request code 1) set neither action nor data; filterEquals ignores
     * extras. A speaker widget's intent must differ from both, and from every other widget's.
     */
    @Test public void aSpeakerWidgetsIntentNeverMatchesTheNotificationsOrAnotherWidget() {
        String notification = WidgetTarget.identity(WidgetTarget.NOW_PLAYING, null, null);
        for (int id : new int[] { 0, 1, 2 }) {
            assertNotEquals("widget " + id, notification, WidgetTarget.speakerIdentity(id));
        }
        assertNotEquals(WidgetTarget.speakerIdentity(0), WidgetTarget.speakerIdentity(1));
        assertNotEquals(WidgetTarget.speakerIdentity(1), WidgetTarget.speakerIdentity(2));
        assertEquals("daylight-widget://speaker/1", WidgetTarget.speakerData(1));
        assertFalse(WidgetTarget.SPEAKER_ACTION.isEmpty());
    }

    @Test public void aNewPlacementStartsOnThisPhoneAndAReconfigureOnItsSpeaker() {
        MemoryPrefs prefs = new MemoryPrefs();
        WidgetTarget.put(prefs.edit(), 7, "speaker-grey", "Bedroom Bulb Speaker").apply();
        List<WidgetTarget.Speaker> speakers = WidgetTarget.speakers(SCREENS);
        String[] fresh = WidgetTarget.initial(prefs, 8, false, speakers);
        assertEquals(WidgetTarget.LOCAL, fresh[0]);
        String[] again = WidgetTarget.initial(prefs, 7, true, speakers);
        assertEquals("speaker-grey", again[0]);
        assertEquals("Bedroom Bulb Speaker", again[1]);
        assertEquals("even when its id is reused for a new placement", WidgetTarget.LOCAL,
                WidgetTarget.initial(prefs, 7, false, speakers)[0]);
        assertEquals("a speaker no longer listed: this phone", WidgetTarget.LOCAL,
                WidgetTarget.initial(prefs, 7, true, WidgetTarget.speakers("[]"))[0]);
        assertEquals("a local widget reconfigured", WidgetTarget.LOCAL, WidgetTarget.initial(prefs, 9, true, speakers)[0]);
    }
}
