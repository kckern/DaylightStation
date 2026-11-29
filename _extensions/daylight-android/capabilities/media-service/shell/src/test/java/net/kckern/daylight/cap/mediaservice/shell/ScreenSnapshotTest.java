package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class ScreenSnapshotTest {
    /** The office screen's session as the backend served it on 2026-11-25 (a shared video), trimmed. */
    private static final String LIVE = "{\"ok\":true,\"status\":200,\"snapshot\":{\"sessionId\":\"98ca314f\",\"state\":\"playing\","
            + "\"currentItem\":{\"contentId\":\"share:s28f795b9c0c1\",\"format\":\"video\",\"title\":\"Me at the zoo\","
            + "\"thumbnail\":\"https://home.example/api/v1/display/share:s28f795b9c0c1\",\"duration\":19},"
            + "\"position\":7.5,\"queue\":{\"items\":[{\"id\":\"share:s28f795b9c0c1\",\"title\":\"Shared video\",\"duration\":null,"
            + "\"contentId\":\"share:s28f795b9c0c1\",\"queueItemId\":\"vJNqi2BKe2\",\"priority\":\"queue\"}],"
            + "\"currentIndex\":0,\"upNextCount\":0},"
            + "\"config\":{\"shuffle\":false,\"repeat\":\"off\",\"shader\":\"default\",\"volume\":100,\"playbackRate\":1},"
            + "\"controls\":{\"notes\":[{\"id\":\"n1\",\"kind\":\"replaced\",\"at\":\"2026-11-26T03:22:32.965Z\",\"label\":\"Replaced by Automation\"},"
            + "{\"id\":\"n2\",\"kind\":\"stopped\",\"at\":\"2026-11-26T02:20:24.019Z\",\"label\":\"Stopped by another device\"}]}}}";

    @Test public void theLiveSnapshotReadsAsOneEntryPlayingWithItsRealTitle() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject(LIVE));
        assertEquals(ScreenSnapshot.Reach.PLAYING_OR_PAUSED, s.reach);
        assertEquals("playing", s.state);
        assertEquals(1, s.entries.size());
        assertEquals(0, s.current);
        ScreenSnapshot.Entry e = s.currentEntry();
        assertEquals("vJNqi2BKe2", e.queueItemId);
        // The queue entry still says "Shared video"; the current item has the fetched title.
        assertEquals("Me at the zoo", e.title);
        assertEquals(19_000, e.durationMs);
        assertEquals(7_500, s.positionMs);
        assertEquals(100, s.volume);
        assertEquals("off", s.repeat);
        assertEquals("Replaced by Automation", s.note);
        assertTrue(s.online());
        assertEquals("a note is history while the screen plays", "", s.statusLine("Office"));
    }

    @Test public void anOffScreenKeepsItsLastItemButIsNotOnline() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":503,\"lastSeenAt\":\"t\","
                + "\"snapshot\":{\"state\":\"paused\",\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A film\"},"
                + "\"queue\":{\"items\":[],\"currentIndex\":-1}}}"));
        assertEquals(ScreenSnapshot.Reach.OFF, s.reach);
        assertFalse(s.online());
        assertEquals("A film", s.currentEntry().title);
        assertEquals("Office is off", s.statusLine("Office"));
    }

    @Test public void idleNotOnAndUnreachableEachSayWhatTheyAre() throws Exception {
        assertEquals("Nothing playing on Office", ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":204}")).statusLine("Office"));
        assertEquals("Office is not on", ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":404}")).statusLine("Office"));
        assertEquals("Can't reach home", ScreenSnapshot.parse(new JSONObject("{\"ok\":false,\"error\":\"unreachable\"}")).statusLine("Office"));
        assertEquals("Can't reach home", ScreenSnapshot.parse(null).statusLine("Office"));
    }

    /** The same content twice is two entries, told apart by queueItemId. */
    @Test public void duplicateContentIsTwoEntries() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"paused\","
                + "\"currentItem\":{\"contentId\":\"plex:9\",\"title\":\"Song\"},\"position\":0,"
                + "\"queue\":{\"currentIndex\":1,\"items\":[{\"queueItemId\":\"a\",\"contentId\":\"plex:9\",\"title\":\"Song\"},"
                + "{\"queueItemId\":\"b\",\"contentId\":\"plex:9\",\"title\":\"Song\"},{\"queueItemId\":\"\",\"contentId\":\"plex:3\"}]}}}"));
        assertEquals(2, s.entries.size());
        assertEquals(1, s.current);
        assertEquals("b", s.currentEntry().queueItemId);
    }

    /** A screen playing something outside its queue (a direct load) still shows it. */
    @Test public void aCurrentItemOutsideTheQueueIsShownFirst() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:5\",\"title\":\"Brief\"},\"position\":3,"
                + "\"queue\":{\"currentIndex\":-1,\"items\":[{\"queueItemId\":\"q1\",\"contentId\":\"plex:6\",\"title\":\"Next\"}]}}}"));
        assertEquals(2, s.entries.size());
        assertEquals(0, s.current);
        assertEquals("Brief", s.currentEntry().title);
    }

    @Test public void aPausedScreenSaysWhoPausedIt() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"paused\","
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A\"},\"position\":1,"
                + "\"controls\":{\"notes\":[{\"label\":\"Paused by Phone\",\"at\":\"2026-11-26T06:37:00Z\"}]}}}"));
        assertEquals("Paused by Phone", s.statusLine("Office"));
    }

    @Test public void aPauseFromThisPhoneReadsFromThisPhoneAndAnyOtherOnTheScreen() {
        assertEquals("Paused from this phone", ScreenSnapshot.pausedWords("Paused by Phone", "paused", "Office Screen"));
        assertEquals("Paused on Office Screen", ScreenSnapshot.pausedWords("Paused by the TV remote", "paused", "Office Screen"));
        assertEquals("Shared from this phone", ScreenSnapshot.pausedWords("Shared from this phone", "replaced", "Office Screen"));
        assertEquals("", ScreenSnapshot.pausedWords("", "paused", "Office Screen"));
    }

    /** The player's playlist refuses a repeated id; the parser never hands it one. */
    @Test public void aRepeatedQueueItemIdIsOneEntry() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"queueItemId\":\"a\",\"title\":\"One\"},\"position\":0,"
                + "\"queue\":{\"currentIndex\":-1,\"items\":[{\"queueItemId\":\"a\",\"contentId\":\"plex:1\"},"
                + "{\"queueItemId\":\"a\",\"contentId\":\"plex:1\"},{\"queueItemId\":\"b\",\"contentId\":\"plex:2\"}]}}}"));
        assertEquals(2, s.entries.size());
        java.util.Set<String> ids = new java.util.HashSet<>();
        for (ScreenSnapshot.Entry e : s.entries) assertTrue(e.queueItemId, ids.add(e.queueItemId));
        // currentIndex was -1 but the current item names its entry: that one, not a copy.
        assertEquals(0, s.current);
        assertEquals("a", s.currentEntry().queueItemId);
    }

    @Test public void aBackendFailureIsAFailureNotAScreenState() throws Exception {
        ScreenSnapshot err = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":500}"));
        assertTrue(err.failed());
        assertFalse(err.online());
        assertEquals("Home could not answer for Office", err.statusLine("Office"));
        assertTrue(ScreenSnapshot.unreachable().failed());
        assertEquals("Daylight is starting", ScreenSnapshot.unreachable("Daylight is starting").statusLine("Office"));
        assertFalse(ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":503}")).failed());
    }

    /** The office screen's session for a share started from the phone (2026-11-28): position 0 while playing, a routine origin. */
    private static final String SHARE_NOW = "{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\",\"position\":0,"
            + "\"currentItem\":{\"contentId\":\"share:sd640c2fb5e34\",\"format\":\"video\",\"title\":\"A Song (Official Video) (4K Remaster)\","
            + "\"thumbnail\":\"https://home.example/api/v1/share/jobs/sd640c2fb5e34/thumbnail\",\"duration\":213,"
            + "\"contentTimeline\":{\"expectedEndSeconds\":213}},"
            + "\"queue\":{\"items\":[{\"contentId\":\"share:sd640c2fb5e34\",\"queueItemId\":\"q1\",\"title\":\"Shared video\"}],\"currentIndex\":0},"
            + "\"meta\":{\"origin\":{\"kind\":\"routine\",\"name\":\"Automation\"}},"
            + "\"config\":{\"shuffle\":false,\"repeat\":\"off\",\"volume\":40},"
            + "\"controls\":{\"notes\":[{\"kind\":\"replaced\",\"at\":\"2026-11-28T10:00:00Z\",\"label\":\"Replaced by Automation\"}]}}}";

    @Test public void aRemoteShareIsAVideoWhateverItsFormatCalledItself() throws Exception {
        ScreenSnapshot.Entry e = ScreenSnapshot.parse(new JSONObject(SHARE_NOW)).currentEntry();
        assertTrue(e.video);
        assertEquals("video", e.format);
        for (String format : new String[] { "hls_video", "dash_video" }) {
            JSONObject r = new JSONObject(SHARE_NOW);
            r.getJSONObject("snapshot").getJSONObject("currentItem").put("format", format);
            assertTrue(format, ScreenSnapshot.parse(r).currentEntry().video);
        }
        JSONObject music = new JSONObject(SHARE_NOW);
        music.getJSONObject("snapshot").getJSONObject("currentItem").put("format", "audio").put("contentId", "plex:5");
        music.getJSONObject("snapshot").getJSONObject("queue").getJSONArray("items").getJSONObject(0).put("contentId", "plex:5");
        assertFalse(ScreenSnapshot.parse(music).currentEntry().video);
    }

    @Test public void aSharedItemIsAVideoEvenWithNoFormat() throws Exception {
        JSONObject r = new JSONObject(SHARE_NOW);
        r.getJSONObject("snapshot").getJSONObject("currentItem").remove("format");
        assertTrue(ScreenSnapshot.parse(r).currentEntry().video);
    }

    @Test public void aChannelAndProviderThatTheSnapshotCarriesAreRead() throws Exception {
        JSONObject r = new JSONObject(SHARE_NOW);
        r.getJSONObject("snapshot").getJSONObject("currentItem").put("channel", "A Channel").put("provider", "youtube");
        ScreenSnapshot.Entry e = ScreenSnapshot.parse(r).currentEntry();
        assertEquals("A Channel", e.channel);
        assertEquals("youtube", e.provider);
        assertEquals("", ScreenSnapshot.parse(new JSONObject(SHARE_NOW)).currentEntry().channel);
    }

    @Test public void theReplacedNoteOfAShareReadsAsTheShareNotAnInternalName() throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject(SHARE_NOW));
        assertEquals("replaced", s.noteKind);
        assertEquals("routine", s.originKind);
        assertEquals("Shared from this phone", ScreenSnapshot.noteWords(s.note, s.noteKind, s.currentEntry(), true));
        assertEquals("a share from another phone", "Shared from a phone", ScreenSnapshot.noteWords(s.note, s.noteKind, s.currentEntry(), false));
        assertEquals("with the sharer's name", "Shared from Sam\u2019s phone", ScreenSnapshot.noteWords(s.note, s.noteKind, s.currentEntry(), false, "Sam"));
        assertFalse(ScreenSnapshot.noteWords(s.note, s.noteKind, s.currentEntry(), false).contains("Automation"));
        assertEquals("another note is its own label", "Paused by Phone", ScreenSnapshot.noteWords("Paused by Phone", "paused", s.currentEntry(), true));
        ScreenSnapshot.Entry music = new ScreenSnapshot.Entry("q", "plex:5", "A song", "", 1000);
        assertEquals("a replaced note on music is left as the backend words it", "Replaced by Automation", ScreenSnapshot.noteWords("Replaced by Automation", "replaced", music, true));
    }

    @Test public void aShareOriginsNameIsRead() throws Exception {
        JSONObject r = new JSONObject(SHARE_NOW);
        r.getJSONObject("snapshot").getJSONObject("meta").put("origin", new JSONObject().put("kind", "share").put("name", "Sam"));
        ScreenSnapshot s = ScreenSnapshot.parse(r);
        assertEquals("share", s.originKind);
        assertEquals("Sam", s.originName);
        assertEquals("Shared from Sam\u2019s phone", s.noteLine(false));
        assertEquals("Shared from this phone", s.noteLine(true));
    }

    @Test public void theScreensPlaybackRateIsReadWhenItCarriesOne() throws Exception {
        ScreenSnapshot with = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A\"},\"position\":1,\"config\":{\"playbackRate\":1.25}}}"));
        assertEquals(1.25f, with.rate, 0.001f);
        ScreenSnapshot without = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A\"},\"position\":1}}"));
        assertTrue("no rate: speed is not offered", without.rate < 0);
    }

    @Test public void aLiveItemOrAnEmbedLocksTheSpeed() throws Exception {
        ScreenSnapshot live = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex-live:x\",\"title\":\"A\",\"isLive\":true},\"position\":1,\"config\":{\"playbackRate\":1}}}"));
        assertTrue(live.rateLocked);
        ScreenSnapshot film = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"plex:1\",\"title\":\"A\"},\"position\":1,\"config\":{\"playbackRate\":1}}}"));
        assertFalse(film.rateLocked);
    }
}
