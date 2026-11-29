package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.C;

/** The audio attributes' content type by what is current: a video is a movie, everything else music. Pure. */
final class AudioKind {
    private AudioKind() { }

    static int contentTypeFor(boolean video) {
        return video ? C.AUDIO_CONTENT_TYPE_MOVIE : C.AUDIO_CONTENT_TYPE_MUSIC;
    }

    /** Whether the player's attributes must be set again: only when the content type differs (a change flushes the audio sink). */
    static boolean changes(int current, boolean video) {
        return current != contentTypeFor(video);
    }
}
