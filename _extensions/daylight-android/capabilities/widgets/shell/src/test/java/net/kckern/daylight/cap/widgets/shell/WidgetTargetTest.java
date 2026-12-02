package net.kckern.daylight.cap.widgets.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.List;
import java.util.Map;

/** A playlist widget's destination: stored with the assignment, drawn as a badge, tapped into a background start. */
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

    @Test public void aSpeakerTapCarriesTheStartForTheBackgroundService() {
        assertEquals("net.kckern.daylight.cap.mediaservice.shell.SpeakerStartService", WidgetTarget.SPEAKER_SERVICE);
        Map<String, Object> x = WidgetTarget.startExtras(7, "speaker-grey", "Bedroom Bulb Speaker", "plex:440630", "4th of July",
                false, "https://a/b.jpg");
        assertEquals(7, x.get("widget"));
        assertEquals("speaker-grey", x.get("target"));
        assertEquals("Bedroom Bulb Speaker", x.get("targetName"));
        assertEquals(false, x.get("starting.shuffle"));
        assertEquals("c:plex:440630", x.get("starting.id"));
        assertEquals("4th of July", x.get("starting.title"));
        assertEquals("https://a/b.jpg", x.get("starting.art"));
        assertFalse("no Now playing hand-over any more", x.containsKey("starting.play"));
        assertEquals(true, WidgetTarget.startExtras(1, "speaker-grey", "", "plex:1", "", true, null).get("starting.shuffle"));
        assertEquals("speaker-grey", WidgetTarget.startExtras(1, "speaker-grey", "", "plex:1", "", true, null).get("targetName"));
    }

    /** The tap is a foreground-service PendingIntent to the background start, never an activity. */
    @Test public void aSpeakerTapOpensNoWindow() throws Exception {
        String src = new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(
                "src/main/java/net/kckern/daylight/cap/widgets/shell/ButtonWidgetProvider.java")), java.nio.charset.StandardCharsets.UTF_8);
        int from = src.indexOf("private static RemoteViews renderOnSpeaker(");
        int to = src.indexOf("static RemoteViews render(Context context, int widgetId)");
        assertTrue(from > 0 && to > from);
        String speaker = src.substring(from, to);
        assertTrue(speaker, speaker.contains("PendingIntent.getForegroundService(context, widgetId, start,"));
        assertTrue(speaker.contains("FLAG_IMMUTABLE"));
        assertFalse("no activity is opened by a speaker widget", speaker.contains("getActivity("));
        assertFalse(speaker.contains("NOW_PLAYING"));
        assertTrue(speaker.contains("setClassName(context, WidgetTarget.SPEAKER_SERVICE)"));
    }

    @Test public void theChoosersListIsTheHouseholdsFreshListOverTheCache() {
        // The phone's old cache: the headband under an old name, no grey speaker.
        List<WidgetTarget.Speaker> cached = WidgetTarget.speakers("[{\"id\":\"speaker-white\",\"name\":\"10-SYNC Speaker\",\"type\":\"speaker\"},"
                + "{\"id\":\"speaker-old\",\"name\":\"Old\",\"type\":\"speaker\"}]");
        cached.get(0).off = true;
        String fresh = "[{\"id\":\"speaker-grey\",\"name\":\"Bedroom Bulb Speaker\",\"type\":\"speaker\"},"
                + "{\"id\":\"speaker-white\",\"name\":\"White musiCozy Headband\",\"type\":\"speaker\"},"
                + "{\"id\":\"office-tv\",\"name\":\"Office\",\"type\":\"linux-pc\"}]";
        List<WidgetTarget.Speaker> now = WidgetTarget.refreshed(cached, fresh);
        assertEquals(2, now.size());
        assertEquals("speaker-grey", now.get(0).id);
        assertEquals("Bedroom Bulb Speaker", now.get(0).name);
        assertEquals("speaker-white", now.get(1).id);
        assertEquals("renamed", "White musiCozy Headband", now.get(1).name);
        assertTrue("its Off mark is kept", now.get(1).off);
        assertFalse("a new speaker is not marked off", now.get(0).off);
        assertSame("no answer keeps the cache", cached, WidgetTarget.refreshed(cached, null));
        assertSame("an unreadable answer keeps the cache", cached, WidgetTarget.refreshed(cached, "not json"));
        assertTrue("a household with no speaker any more has none", WidgetTarget.refreshed(cached, "[]").isEmpty());
        assertEquals(fresh.length() > 0, WidgetTarget.screensItems("{\"ok\":true,\"items\":" + fresh + "}") != null);
        assertNull(WidgetTarget.screensItems("{\"ok\":false,\"error\":\"unreachable\"}"));
        assertNull(WidgetTarget.screensItems("nope"));
    }

    @Test public void aSpeakerWidgetIsDrawnWithItsCurrentName() {
        List<WidgetTarget.Speaker> listed = WidgetTarget.speakers(SCREENS);
        assertEquals("Bedroom Bulb Speaker", WidgetTarget.currentName("speaker-grey", "Old name", listed));
        assertEquals("not listed: the name it was chosen under", "10-SYNC Speaker",
                WidgetTarget.currentName("speaker-white", "10-SYNC Speaker", listed));
        assertEquals("speaker-white", WidgetTarget.currentName("speaker-white", "", null));
    }

    @Test public void theCardShowsShortWordsAndSpeaksTheWholeSentence() {
        net.kckern.daylight.shellkit.SpeakerWidgetState.Phase P = null;
        WidgetTarget.Card ready = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.READY,
                "4th of July", "Bedroom Bulb Speaker", "");
        assertEquals(WidgetTarget.Card.Mark.PLAY, ready.mark);
        assertEquals("", ready.words);
        assertEquals("4th of July, on Bedroom Bulb Speaker. Plays there", ready.description);
        WidgetTarget.Card starting = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.STARTING,
                "4th of July", "Bedroom Bulb Speaker", "");
        assertEquals(WidgetTarget.Card.Mark.LOADING, starting.mark);
        assertEquals("Starting\u2026", starting.words);
        WidgetTarget.Card playing = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.PLAYING,
                "4th of July", "Bedroom Bulb Speaker", "");
        assertEquals(WidgetTarget.Card.Mark.PLAYING, playing.mark);
        assertEquals("Playing", playing.words);
        assertEquals("4th of July, on Bedroom Bulb Speaker. Playing on Bedroom Bulb Speaker", playing.description);
        WidgetTarget.Card refused = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.REFUSED,
                "4th of July", "Bedroom Bulb Speaker", "Bedroom Bulb Speaker is off.");
        assertEquals(WidgetTarget.Card.Mark.PROBLEM, refused.mark);
        assertEquals("Couldn't start", refused.words);
        assertEquals("the server's sentence is spoken", "4th of July, on Bedroom Bulb Speaker. Bedroom Bulb Speaker is off.",
                refused.description);
        WidgetTarget.Card timeout = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.TIMEOUT,
                "4th of July", "Bedroom Bulb Speaker", "");
        assertEquals(WidgetTarget.Card.Mark.PROBLEM, timeout.mark);
        assertEquals("Didn't start", timeout.words);
        WidgetTarget.Card gone = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.GONE,
                "4th of July", "10-SYNC Speaker", "");
        assertEquals(WidgetTarget.Card.Mark.PROBLEM, gone.mark);
        assertEquals("Speaker gone \u00b7 choose another", gone.words);
        assertTrue(gone.description, gone.description.contains("10-SYNC Speaker isn't available any more"));
        WidgetTarget.Card busy = WidgetTarget.card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.BUSY,
                "4th of July", "Bedroom Bulb Speaker", "");
        assertEquals("Already playing \u00b7 tap to replace", busy.words);
        assertEquals(WidgetTarget.Card.Mark.PLAY, WidgetTarget.card(P, "x", "y", "").mark);
        for (WidgetTarget.Card c : new WidgetTarget.Card[] { ready, starting, playing, refused, timeout, gone, busy }) {
            assertFalse("no ids in the words: " + c.words, c.words.contains("speaker-"));
            assertTrue("fits the card: " + c.words, c.words.length() <= net.kckern.daylight.shellkit.SpeakerWidgetState.CARD_WORDS_MAX);
        }
    }

    @Test public void aPickFromAListDrawnBeforeTheRefreshIsChecked() {
        List<WidgetTarget.Speaker> listed = WidgetTarget.speakers(SCREENS);
        String[] ok = WidgetTarget.pickable("speaker-grey", "Old name", listed);
        assertEquals("speaker-grey", ok[0]);
        assertEquals("its current name", "Bedroom Bulb Speaker", ok[1]);
        assertEquals("a speaker that left the list: this phone", WidgetTarget.LOCAL,
                WidgetTarget.pickable("speaker-white", "10-SYNC Speaker", listed)[0]);
        assertEquals(WidgetTarget.LOCAL, WidgetTarget.pickable(WidgetTarget.LOCAL, "", listed)[0]);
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
