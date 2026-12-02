package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import net.kckern.daylight.api.PayloadPort;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class PayloadMediaTest {
    private final List<String> seen = new ArrayList<>();
    private PayloadPort.Handler handler;

    private void attach(final String answer) {
        handler = request -> { seen.add(request); return answer; };
        PayloadPort.named(PayloadMedia.PORT).attach(handler);
    }

    @After public void tearDown() {
        if (handler != null) PayloadPort.named(PayloadMedia.PORT).detach(handler);
    }

    /** The payload's capability attaches to a port of this name (MediaServiceCapability.PORT). */
    @Test public void thePortIsTheOneThePayloadServes() {
        assertEquals("media", PayloadMedia.PORT);
    }

    @Test public void theThreeRequestsAreWhatThePayloadReads() throws Exception {
        attach("{\"ok\":true}");
        PayloadMedia media = new PayloadMedia();
        media.browse("c:plex:9", 2, 50, 0);
        JSONObject browse = new JSONObject(seen.get(0));
        assertEquals("browse", browse.getString("op"));
        assertEquals("c:plex:9", browse.getString("parent"));
        assertEquals(2, browse.getInt("page"));

        media.resolve(Arrays.asList("p:plex:11|plex:9", "c:plex:10"), -1, false, 0);
        JSONObject resolve = new JSONObject(seen.get(1));
        assertEquals("resolve", resolve.getString("op"));
        assertEquals("c:plex:10", resolve.getJSONArray("ids").getString(1));

        media.event("plex:11", "So What", "list-9", 30_000, 300_000, "playing");
        JSONObject event = new JSONObject(seen.get(2));
        assertEquals("event", event.getString("op"));
        assertEquals("plex:11", event.getString("id"));
        assertEquals(30_000, event.getLong("positionMs"));
        assertEquals(300_000, event.getLong("durationMs"));
        assertEquals("playing", event.getString("state"));
        assertEquals("list-9", event.getString("listId"));
    }

    /** The text ops (readalong B3) carry what the payload's track-text, text-anchor, text-browse and text-collections read. */
    @Test public void theTextRequestsAreWhatThePayloadReads() throws Exception {
        attach("{\"ok\":true}");
        PayloadMedia media = new PayloadMedia();
        media.trackText("talk:ldsgc/ldsgc202510/12", 0);
        JSONObject text = new JSONObject(seen.get(0));
        assertEquals("track-text", text.getString("op"));
        assertEquals("talk:ldsgc/ldsgc202510/12", text.getString("id"));

        media.textAnchor("talk:ldsgc/ldsgc202510/12", 3, 4000, "r1", 0);
        JSONObject anchor = new JSONObject(seen.get(1));
        assertEquals("text-anchor", anchor.getString("op"));
        assertEquals(3, anchor.getInt("block"));
        assertEquals(4000, anchor.getLong("positionMs"));
        assertEquals("r1", anchor.getString("rev"));

        media.textBrowse("scripture/bom", 0);
        JSONObject browse = new JSONObject(seen.get(2));
        assertEquals("text-browse", browse.getString("op"));
        assertEquals("scripture/bom", browse.getString("path"));

        media.textCollections(0);
        assertEquals("text-collections", new JSONObject(seen.get(3)).getString("op"));
    }

    @Test public void withNoPayloadABrowseSaysSoAndAnEventIsDropped() throws Exception {
        PayloadMedia media = new PayloadMedia();
        try { media.browse("root", 0, 50, 0); fail("answered with no payload"); }
        catch (PayloadPort.NotReadyException expected) { }
        assertFalse("an event with nobody to take it is dropped, and nothing is thrown",
                media.event("plex:11", "So What", "", 30_000, 300_000, "playing"));
        assertFalse(media.awaitReady(0));
    }

    @Test public void aPayloadThatThrowsIsAFailedCallAndNotACrash() throws Exception {
        handler = request -> { throw new IllegalStateException("swapped out"); };
        PayloadPort.named(PayloadMedia.PORT).attach(handler);
        PayloadMedia media = new PayloadMedia();
        assertFalse(media.event("plex:11", "So What", "", 30_000, 300_000, "playing"));
        try { media.browse("root", 0, 50, 0); fail(); } catch (IllegalStateException expected) { }
        assertTrue(media.awaitReady(0));
    }

    /** A car's start always asks a talk's sound alone (readalong spec 7.4): talkAudio, whatever the phone's remembered stage. */
    @Test public void aCarsStartAsksATalksSoundAlone() throws Exception {
        attach("{\"ok\":true,\"tracks\":[{\"id\":\"plex:1\",\"url\":\"https://kiosk.example/s/1\",\"title\":\"T\"}],\"startIndex\":0}");
        PayloadMedia media = new PayloadMedia();
        media.resolve(Arrays.asList("p:talk:ldsgc/ldsgc202510/12|text:talk/ldsgc/ldsgc202510"), -1, false, false, false, true, 0);
        assertTrue(new JSONObject(seen.get(0)).optBoolean("talkAudio"));
        media.resolve(Arrays.asList("p:talk:ldsgc/ldsgc202510/12"), -1, false, false, false, false, 0);
        assertFalse("the phone keeps its remembered stage (none here: the picture)", new JSONObject(seen.get(1)).has("talkAudio"));
        media.resolveShortcut("c:menu:drive", false, true, 0);
        assertTrue("Driving Radio is the car's", new JSONObject(seen.get(2)).optBoolean("talkAudio"));
        media.resolveShortcut("c:menu:drive", false, 0);
        assertFalse(new JSONObject(seen.get(3)).has("talkAudio"));
    }
}
