package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class VideoMimeTest {
    @Test public void hlsVideoIsHls() { assertEquals("application/x-mpegURL", Track.mimeOf("hls_video")); }

    @Test public void progressiveAudioAndUnknownAreLeftToThePlayer() {
        assertNull(Track.mimeOf("video"));
        assertNull(Track.mimeOf("audio"));
        assertNull(Track.mimeOf(""));
        assertNull(Track.mimeOf(null));
    }

    @Test public void aStreamingShareWithPlainVideoFormatButAnM3u8UrlIsHls() {
        assertEquals("application/x-mpegURL", Track.mimeOf("video", "https://home.example/api/v1/share/s0123456789ab/master.m3u8"));
        assertEquals("a query string does not hide it", "application/x-mpegURL", Track.mimeOf("video", "https://h.example/x/index.m3u8?token=abc"));
        assertEquals("application/x-mpegURL", Track.mimeOf("", "https://h.example/x.M3U8"));
        assertNull("a progressive file stays with the player", Track.mimeOf("video", "https://h.example/x/clip.mp4?name=a.m3u8x"));
        assertNull(Track.mimeOf("video", null));
        assertEquals("the format still wins", "application/x-mpegURL", Track.mimeOf("hls_video", "https://h.example/x"));
    }
}
