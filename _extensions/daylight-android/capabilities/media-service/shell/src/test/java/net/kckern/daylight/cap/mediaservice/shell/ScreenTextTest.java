package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Map;

/** A screen as the target of a text item (spec 7.7): the item's kind and picture from the snapshot, warming, the hand-back. */
public class ScreenTextTest {
    private static ScreenSnapshot.Entry current(String contentId, String format) throws Exception {
        ScreenSnapshot s = ScreenSnapshot.parse(new JSONObject("{\"ok\":true,\"status\":200,\"snapshot\":{\"state\":\"playing\","
                + "\"currentItem\":{\"contentId\":\"" + contentId + "\",\"format\":\"" + format + "\",\"title\":\"T\",\"duration\":900},"
                + "\"position\":120,\"queue\":{\"currentIndex\":0,\"items\":[{\"queueItemId\":\"q1\",\"contentId\":\"" + contentId + "\"}]}}}"));
        return s.currentEntry();
    }

    @Test public void aTalkOnAScreenIsATalkWithAPictureAndNeverAVideo() throws Exception {
        ScreenSnapshot.Entry e = current("talk:ldsgc/ldsgc202510/12", "video");
        assertEquals("talk", e.textKind);
        assertTrue(e.picture);
        assertFalse("the phone shows its text, never the picture", e.video);
        Map<String, Object> x = ScreenPlayer.textExtras(e);
        assertEquals("talk", x.get(TextFields.EXTRA_TEXT));
        assertEquals(Boolean.TRUE, x.get(TextFields.EXTRA_PICTURE));
    }

    @Test public void aLegacyTalkIdStillReadsAsATalk() throws Exception {
        assertEquals("talk", current("readalong:talks/ldsgc202510/12", "readalong").textKind);
    }

    @Test public void scripturePoemsAndHymnsCarryTheirKindAndNoPicture() throws Exception {
        for (String[] c : new String[][] {
                { "readalong:scripture/bom/sebom/31103", "readalong", "scripture" },
                { "readalong:poetry/remedy/01", "readalong", "poem" },
                { "singalong:hymn/5", "singalong", "hymn" } }) {
            ScreenSnapshot.Entry e = current(c[0], c[1]);
            assertEquals(c[2], e.textKind);
            assertFalse(e.picture);
            assertFalse(e.video);
            Map<String, Object> x = ScreenPlayer.textExtras(e);
            assertEquals(c[2], x.get(TextFields.EXTRA_TEXT));
            assertFalse(x.containsKey(TextFields.EXTRA_PICTURE));
        }
    }

    @Test public void anythingElseIsAsBefore() throws Exception {
        ScreenSnapshot.Entry film = current("plex:9", "video");
        assertEquals("", film.textKind);
        assertTrue(film.video);
        assertTrue(ScreenPlayer.textExtras(film).isEmpty());
        ScreenSnapshot.Entry primary = current("singalong:primary/2", "singalong");
        assertEquals("", primary.textKind);
        assertTrue(ScreenPlayer.textExtras(primary).isEmpty());
        assertTrue(ScreenPlayer.textExtras(null).isEmpty());
    }

    @Test public void aScreensTextItemIsWarmedAsSpokenNotAsVideo() {
        assertEquals(PreloadPlan.Kind.MUSIC, Preloader.screenKind(true, "talk"));
        assertEquals(PreloadPlan.Kind.MUSIC, Preloader.screenKind(false, "scripture"));
        assertEquals(PreloadPlan.Kind.VIDEO, Preloader.screenKind(true, ""));
        assertEquals(PreloadPlan.Kind.MUSIC, Preloader.screenKind(false, ""));
        // A talk's text is the one thing asked for it: DetailWarm skips video, and a talk has no waveform asked.
        java.util.List<DetailWarm.Ask> asks = DetailWarm.asks(java.util.Collections.singletonList(
                new DetailWarm.Item("talk:ldsgc/ldsgc202510/12", Preloader.screenKind(true, "talk"), "talk")), PreloadPlan.Mode.FULL);
        assertEquals(1, asks.size());
        assertEquals(java.util.Collections.singletonList(DetailWarm.TEXT), asks.get(0).what);
    }

    @Test public void handingATextItemBackToThisPhonePlaysItHereAtTheScreensPlace() {
        assertEquals("p:talk:ldsgc/ldsgc202510/12", TextStage.Rules.handBackId("talk:ldsgc/ldsgc202510/12", "talk"));
        assertEquals("p:talk:ldsgc/ldsgc202510/12", TextStage.Rules.handBackId("readalong:talks/ldsgc202510/12", "talk"));
        assertEquals("p:singalong:hymn/5", TextStage.Rules.handBackId("singalong:hymn/5", "hymn"));
        assertNull("anything else moves as before", TextStage.Rules.handBackId("plex:9", ""));
        assertNull(TextStage.Rules.handBackId(null, "talk"));
        assertEquals(754_000, TextStage.Rules.handBackAt(754_000, 900_000));
        assertEquals(0, TextStage.Rules.handBackAt(0, 900_000));
        assertEquals("at its end: from the start", 0, TextStage.Rules.handBackAt(900_000, 900_000));
        assertEquals("length unknown: the place", 5_000, TextStage.Rules.handBackAt(5_000, 0));
        // On this phone a talk opens in Watch and read (unless the person hid the picture); on a screen it was Read.
        assertEquals(TalkStage.Mode.BOTH, TextStage.Rules.talkOpening(null, false, false));
        assertEquals(TalkStage.Mode.BOTH, TextStage.Rules.talkOpening("both", false, false));
        assertEquals(TalkStage.Mode.READ, TextStage.Rules.talkOpening(null, false, true));
    }

    /** A container on a screen (a list it was loaded with) is not a text item: no text asked, nothing handed back. */
    @Test public void aContainerShapedItemIsNotAText() throws Exception {
        for (String[] c : new String[][] {
                { "talk:ldsgc/ldsgc202510", "video" }, { "talk:ldsgc202510", "video" }, { "readalong:scripture/bom", "readalong" },
                { "scripture:nt", "readalong" }, { "readalong:poetry/remedy", "readalong" }, { "singalong:hymn/", "singalong" } }) {
            ScreenSnapshot.Entry e = current(c[0], c[1]);
            assertEquals(c[0], "", e.textKind);
            assertFalse(e.picture);
            assertTrue(c[0], ScreenPlayer.textExtras(e).isEmpty());
            assertEquals("video as its format says: " + c[0], ScreenSnapshot.isVideoFormat(c[1]), e.video);
            assertEquals(c[0], e.mediaId());
            assertNull(TextStage.Rules.handBackId(e.mediaId(), e.textKind));
            assertNull(TextStage.Rules.handBackId(c[0], "talk"));
        }
    }

    /** A legacy id on a screen is known (and its text asked and warmed) by its canonical id, so caches don't split. */
    @Test public void aLegacyIdIsKnownByItsCanonicalId() throws Exception {
        assertEquals("talk:ldsgc/ldsgc202510/12", current("readalong:talks/ldsgc202510/12", "readalong").mediaId());
        assertEquals("singalong:hymn/5", current("hymn:5", "singalong").mediaId());
        assertEquals("plex:9", current("plex:9", "video").mediaId());
    }

    /** The phone starts a handed-back item only once the screen took the pause; otherwise the screen's own words. */
    @Test public void theHandBackStartsOnlyWhenTheScreenTookThePause() throws Exception {
        assertNull(TextStage.Rules.handBackRefusal(new JSONObject("{\"ok\":true,\"status\":200,\"accepted\":true}"), "Office"));
        assertEquals("Can't reach home", TextStage.Rules.handBackRefusal(null, "Office"));
        assertEquals("Office is off", TextStage.Rules.handBackRefusal(
                new JSONObject("{\"ok\":true,\"status\":409,\"code\":\"DEVICE_OFFLINE\"}"), "Office"));
        assertEquals("Another phone is playing on this speaker", TextStage.Rules.handBackRefusal(
                new JSONObject("{\"ok\":true,\"status\":409,\"code\":\"BUSY\",\"message\":\"Another phone is playing on this speaker\"}"), "Garage"));
        assertEquals("Office did not answer in time; it may still happen", TextStage.Rules.handBackRefusal(
                new JSONObject("{\"ok\":true,\"status\":502,\"code\":\"no_answer\"}"), "Office"));
    }
    /**
     * The hand-back's pause is out up to PlayBudget.SCREEN_MS: a start the person makes here meanwhile (a new
     * Starting, or a play request still waiting) stands, and the ack plays nothing over it.
     */
    @Test public void aStartMadeHereWhileTheScreenAnswersIsNotReplacedByTheHandBack() {
        long then = Starting.made();
        assertTrue("nothing started meanwhile", TextStage.Rules.handBackStands(then, null, Starting.made(), null));
        new Starting("local", "c:plex:1", "Something else", "", "", 1_000);
        assertFalse("a start here since", TextStage.Rules.handBackStands(then, null, Starting.made(), null));
        // It already landed (Now playing's starting is null again): the count still says a start was made.
        assertFalse(TextStage.Rules.handBackStands(then, null, then + 1, null));
        assertFalse("a play request waiting", TextStage.Rules.handBackStands(then, null, then, "p:plex:9"));
        assertFalse(TextStage.Rules.handBackStands(then, "p:plex:9", then, null));
        assertTrue("the same request still waiting", TextStage.Rules.handBackStands(then, "p:plex:9", then, "p:plex:9"));
    }
}
