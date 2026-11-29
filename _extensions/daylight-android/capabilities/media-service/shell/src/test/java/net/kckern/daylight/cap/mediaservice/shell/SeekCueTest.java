package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class SeekCueTest {
    @Test public void aSeekingLinePulsesAndIsAnnouncedOnce() {
        assertTrue(SeekCue.seeking("Seeking to 1:20…"));
        assertFalse(SeekCue.seeking(""));
        assertFalse(SeekCue.seeking("The screen didn’t move to 1:20"));
        assertFalse(SeekCue.seeking(null));
        assertEquals("Seeking to 1:20", SeekCue.announcement("", "Seeking to 1:20…"));
        assertNull("the same target is not said again", SeekCue.announcement("Seeking to 1:20…", "Seeking to 1:20…"));
        assertEquals("a new target is", "Seeking to 0:30", SeekCue.announcement("Seeking to 1:20…", "Seeking to 0:30…"));
        assertNull(SeekCue.announcement("Seeking to 1:20…", ""));
        assertEquals("a refused seek is said", "The screen didn’t move to 1:20", SeekCue.announcement("Seeking to 1:20…", "The screen didn’t move to 1:20"));
    }
}
