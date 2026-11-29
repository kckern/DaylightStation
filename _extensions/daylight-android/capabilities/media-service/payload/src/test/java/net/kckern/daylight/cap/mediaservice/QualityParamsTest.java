package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class QualityParamsTest {
    private static final String HOME = "https://home.example";

    @Test public void anUnmeteredLinkChangesNothingSoTheServerKeepsDirectPlay() {
        String part = HOME + "/api/v1/proxy/plex/library/parts/6788/1587336605/file.mp4";
        assertEquals(part, QualityParams.rewrite(part, "plex:7284", false));
        assertEquals("", QualityParams.query(false));
    }

    @Test public void aMeteredLinkCapsAPlexStreamMint() {
        String mint = HOME + "/api/v1/proxy/plex/stream/7284?session=abc";
        assertEquals(HOME + "/api/v1/proxy/plex/stream/7284?session=abc&maxResolution=720&maxVideoBitrate=4000", QualityParams.rewrite(mint, "plex:7284", true));
        assertEquals("720 and 4000 kbps", "maxResolution=720&maxVideoBitrate=4000", QualityParams.query(true));
    }

    /** A direct part cannot be capped: it is minted as a capped transcode instead (any cap forces one on the server). */
    @Test public void aMeteredLinkMintsADirectPartAsACappedStream() {
        String part = HOME + "/api/v1/proxy/plex/library/parts/6788/1587336605/file.mp4";
        assertEquals(HOME + "/api/v1/proxy/plex/stream/7284?maxResolution=720&maxVideoBitrate=4000", QualityParams.rewrite(part, "plex:7284", true));
    }

    @Test public void aCapAlreadyOnTheUrlIsNotRepeated() {
        String mint = HOME + "/api/v1/proxy/plex/stream/7284?maxResolution=480&maxVideoBitrate=1500";
        assertEquals(HOME + "/api/v1/proxy/plex/stream/7284?maxResolution=720&maxVideoBitrate=4000", QualityParams.rewrite(mint, "plex:7284", true));
    }

    @Test public void onlyPlexVideoIsCapped() {
        String other = HOME + "/api/v1/share/jobs/s0123456789ab/media";
        assertEquals(other, QualityParams.rewrite(other, "share:s0123456789ab", true));
        assertEquals(HOME + "/x/y.m3u8", QualityParams.rewrite(HOME + "/x/y.m3u8", "plex:1", true));
        assertEquals(other, QualityParams.rewrite(other, "plex:1/2", true));
        assertNull(QualityParams.rewrite(null, "plex:1", true));
    }

    @Test public void aMintedStreamIsHls() {
        assertTrue(QualityParams.mintsHls(HOME + "/api/v1/proxy/plex/stream/7284?maxResolution=720", "plex:7284", true));
        assertFalse(QualityParams.mintsHls(HOME + "/api/v1/share/jobs/s0123456789ab/media", "share:s0123456789ab", true));
        assertFalse(QualityParams.mintsHls(HOME + "/api/v1/proxy/plex/library/parts/1/2/file.mp4", "plex:7284", false));
    }
}
