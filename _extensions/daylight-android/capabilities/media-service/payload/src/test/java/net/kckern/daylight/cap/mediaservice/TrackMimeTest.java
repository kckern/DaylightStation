package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class TrackMimeTest {
    @Test public void aPlaylistPathIsHlsWhateverTheFormatSays() {
        assertEquals("application/x-mpegURL", Track.mimeOf("video", "https://home.example/a/b/index.m3u8?token=1"));
    }

    /** A proxied stream names the real address in its src parameter. */
    @Test public void aProxiedPlaylistIsFoundInItsSrcParameter() {
        assertEquals("application/x-mpegURL", Track.mimeOf("video", "https://home.example/api/v1/proxy/stream?src=https%3A%2F%2Fcdn.example%2Fv%2Findex.m3u8%3Fsig%3D1"));
        assertEquals("application/x-mpegURL", Track.mimeOf("video", "https://home.example/api/v1/proxy/stream?a=1&src=https%3A%2F%2Fcdn.example%2Fv%2Findex.m3u8"));
        assertNull("a progressive file named in src is not HLS", Track.mimeOf("video", "https://home.example/api/v1/proxy/stream?src=https%3A%2F%2Fcdn.example%2Fv.mp4"));
        assertNull(Track.mimeOf("video", "https://home.example/a.mp4"));
    }

    @Test public void theFormatAloneStillSaysHls() {
        assertEquals("application/x-mpegURL", Track.mimeOf("hls_video", "https://home.example/api/v1/proxy/plex/stream/9"));
    }
}
