package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

public class PlexSessionTest {
    private static final String UUID = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";
    private static final String BASE = "https://home.example";

    @Test public void theSessionIsInTheResolvedSegmentPath() {
        assertEquals(UUID, PlexSession.uuidOf(BASE, BASE + "/api/v1/proxy/plex/video/:/transcode/universal/session/" + UUID + "/base/00001.ts"));
        assertEquals(UUID, PlexSession.uuidOf(BASE, BASE + "/api/v1/proxy/plex/video/:/transcode/universal/session/" + UUID.toUpperCase() + "/base/index.m3u8?x=1").toLowerCase());
    }

    @Test public void onlyOurOwnResolvedUrlOwnsASession() {
        assertNull("another host", PlexSession.uuidOf(BASE, "https://evil.example/api/v1/proxy/plex/video/:/transcode/universal/session/" + UUID + "/a.ts"));
        assertNull("not a session path", PlexSession.uuidOf(BASE, BASE + "/api/v1/proxy/plex/stream/42?session=" + UUID));
        assertNull("a client id in the query is not ownership", PlexSession.uuidOf(BASE, BASE + "/api/v1/proxy/plex/library/parts/1/2/file.mp4?X-Plex-Session-Identifier=" + UUID));
        assertNull("a short id", PlexSession.uuidOf(BASE, BASE + "/api/v1/proxy/plex/video/:/transcode/universal/session/abc/a.ts"));
        assertNull("credentials in the URL", PlexSession.uuidOf(BASE, "https://u:p@home.example/api/v1/proxy/plex/video/:/transcode/universal/session/" + UUID + "/a.ts"));
        assertNull(PlexSession.uuidOf(BASE, null));
        assertNull(PlexSession.uuidOf(null, BASE));
        assertNull(PlexSession.uuidOf(BASE, "not a url"));
    }

    @Test public void theStopPathIsFixed() {
        assertEquals("/api/v1/proxy/plex/video/:/transcode/universal/stop?session=" + UUID, PlexSession.stopPath(UUID));
        assertNull(PlexSession.stopPath("x; rm"));
    }

    /** Sessions are released when their item is left, and all of them when playback stops or the service ends. */
    @Test public void aLedgerReleasesAnItemsSessionsWhenItIsLeft() {
        PlexSession.Ledger l = new PlexSession.Ledger();
        l.observe("plex:1", UUID);
        l.observe("plex:1", UUID);
        l.observe("plex:2", "11111111-2222-3333-4444-555555555555");
        assertEquals(Collections.singletonList(UUID), l.leaving("plex:2"));
        assertTrue("released once", l.leaving("plex:2").isEmpty());
        assertEquals(Collections.singletonList("11111111-2222-3333-4444-555555555555"), l.all());
        assertTrue(l.all().isEmpty());
    }

    @Test public void theLedgerStaysBounded() {
        PlexSession.Ledger l = new PlexSession.Ledger();
        for (int i = 0; i < 100; i++) l.observe("plex:" + i, String.format("%08d-2222-3333-4444-555555555555", i));
        assertTrue(l.all().size() <= PlexSession.Ledger.MAX);
    }
}
