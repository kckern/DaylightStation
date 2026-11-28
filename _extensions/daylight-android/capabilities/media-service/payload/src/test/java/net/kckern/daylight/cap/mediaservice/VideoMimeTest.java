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
}
