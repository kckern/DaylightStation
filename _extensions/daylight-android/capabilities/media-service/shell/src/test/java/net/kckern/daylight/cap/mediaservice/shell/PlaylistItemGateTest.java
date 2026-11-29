package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;

public class PlaylistItemGateTest {
    private static final URI MEDIA = URI.create("https://kiosk.example/api/v1/share/playlists/pl-1a2b3c4d/items/3/media");

    private final List<String> calls = new ArrayList<>();
    private final long[] now = { 0 };
    private final List<String> states = new ArrayList<>();
    private String playUrl = "";
    private String limited;

    private PlaylistItemGate gate() {
        return new PlaylistItemGate(new PlaylistItemGate.Ops() {
            @Override public String play(String contentId) { calls.add("play " + contentId); return "{\"ok\":true,\"result\":\"ok\",\"url\":\"" + playUrl + "\"}"; }
            @Override public String status(String pl, String held) {
                calls.add("status " + held);
                if (limited != null) { String l = limited; limited = null; return l; }
                String st = states.isEmpty() ? "downloading" : states.remove(0);
                return "{\"ok\":true,\"result\":\"ok\",\"job\":{\"state\":\"" + st + "\"}}";
            }
        }, () -> now[0], ms -> { calls.add("sleep " + ms); now[0] += ms; });
    }

    @Test public void theItemIsPlayedFirstAndTheMediaAddressOnlyReturnsWhenTheJobIsReady() throws Exception {
        states.add("downloading");
        states.add("downloading");
        states.add("ready");
        URI out = gate().resolve(MEDIA);
        assertEquals("play share:pl-1a2b3c4d:3", calls.get(0));
        assertEquals("no media address before the job is ready: it was polled until ready", 3, calls.stream().filter(c -> c.startsWith("status")).count());
        assertEquals(MEDIA, out);
        assertTrue("it waited between asks", calls.contains("sleep " + PlaylistItemGate.POLL_MS));
    }

    @Test public void aStreamingQuickstartOpensTheStreamAddressPlayAnswered() throws Exception {
        playUrl = "https://kiosk.example/api/v1/stream/abc";
        states.add("streaming");
        assertEquals(URI.create("https://kiosk.example/api/v1/stream/abc"), gate().resolve(MEDIA));
    }

    @Test public void aFailedOrGoneJobThrowsSoThePlayersLadderTakesOver() {
        states.add("failed");
        try { gate().resolve(MEDIA); fail(); } catch (IOException expected) { }
    }

    @Test public void aJobThatNeverGetsReadyTimesOut() {
        try { gate().resolve(MEDIA); fail(); } catch (IOException expected) { }
        assertTrue(now[0] > PlaylistItemGate.TIMEOUT_MS);
    }

    @Test public void aRateLimitPausesForRetryAfterAndIsNotAFailure() throws Exception {
        limited = "{\"ok\":true,\"result\":\"limited\",\"retryAfterMs\":60000}";
        states.add("ready");
        assertEquals(MEDIA, gate().resolve(MEDIA));
        assertTrue(calls.contains("sleep 60000"));
    }

    @Test public void aReadyItemIsNotAskedAgainOnEachRangeRequest() throws Exception {
        states.add("ready");
        PlaylistItemGate g = gate();
        g.resolve(MEDIA);
        int before = calls.size();
        g.resolve(MEDIA);
        assertEquals("the second open made no calls", before, calls.size());
    }

    @Test public void onlyAPlaylistItemsMediaAddressIsHeld() throws Exception {
        URI other = URI.create("https://kiosk.example/api/v1/stream/abc");
        assertFalse(PlaylistItemGate.isItemMedia(other));
        assertEquals(other, gate().resolve(other));
        assertTrue(calls.isEmpty());
        assertTrue(PlaylistItemGate.isItemMedia(MEDIA));
        assertFalse(PlaylistItemGate.isItemMedia(URI.create("https://kiosk.example/api/v1/share/playlists/pl-1a2b3c4d/items/3/thumbnail")));
    }
}
