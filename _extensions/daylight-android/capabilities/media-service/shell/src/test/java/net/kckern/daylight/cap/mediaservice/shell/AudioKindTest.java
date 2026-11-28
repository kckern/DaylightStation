package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import androidx.media3.common.C;

import org.junit.Test;

public class AudioKindTest {
    @Test public void aVideoIsAMovieAndEverythingElseIsMusic() {
        assertEquals(C.AUDIO_CONTENT_TYPE_MOVIE, AudioKind.contentTypeFor(true));
        assertEquals(C.AUDIO_CONTENT_TYPE_MUSIC, AudioKind.contentTypeFor(false));
    }

    @Test public void theAttributesAreSetOnlyWhenTheTypeChanges() {
        assertFalse(AudioKind.changes(C.AUDIO_CONTENT_TYPE_MUSIC, false));
        assertTrue(AudioKind.changes(C.AUDIO_CONTENT_TYPE_MUSIC, true));
        assertFalse(AudioKind.changes(C.AUDIO_CONTENT_TYPE_MOVIE, true));
        assertTrue(AudioKind.changes(C.AUDIO_CONTENT_TYPE_MOVIE, false));
    }
}
