package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Which parts of Now playing's stage belong to what is playing (a {@link MediaKind} kind:
 * music, spoken or video). A video has the picture, so the audio-only parts go: the
 * waveform (its seek bar stays, plain), lyrics, the quality line and swipe-to-skip.
 * Pure.
 */
final class Chrome {
    private Chrome() { }

    /** The waveform drawn on the seek bar, and its levels asked for. */
    static boolean showsWave(String kind) { return !MediaKind.VIDEO.equals(kind); }

    /** The lyrics badge, the lyrics button and tapping the cover for lyrics: music only. */
    static boolean showsLyrics(String kind) { return MediaKind.MUSIC.equals(kind); }

    /** The format and bit-rate line: music only. */
    static boolean showsQuality(String kind) { return MediaKind.MUSIC.equals(kind); }

    /** A sideways swipe on the cover skips to the next or previous item. */
    static boolean swipeSkips(String kind) { return !MediaKind.VIDEO.equals(kind); }

    /** The track's levels and lyrics are asked of home (a video has neither). */
    static boolean asksDetail(String kind) { return !MediaKind.VIDEO.equals(kind); }

    /** As above, and not for a start known to be a video before the item has landed (Starting.video). */
    static boolean asksDetail(String kind, boolean startingVideo) { return !startingVideo && asksDetail(kind); }

    /**
     * The waveform and loudness level asked of home: as {@link #asksDetail(String, boolean)}, and
     * never for a talk (its mp4 or its text kind): its stage is the picture or the text, never a
     * waveform, as the warm has it (DetailWarm).
     */
    static boolean asksLevels(String kind, boolean startingVideo, boolean picture, String textKind) {
        return asksDetail(kind, startingVideo) && !picture && !TalkStage.TALK.equals(textKind);
    }

    /** The service's loudness level for an item (DaylightMediaService.level): not for a talk's picture or sound. */
    static boolean asksLevel(boolean picture, String textKind) {
        return !picture && !TalkStage.TALK.equals(textKind);
    }

    static boolean asksChapters(String kind, boolean startingVideo) { return !startingVideo && asksChapters(kind); }

    /** Chapters are asked of home (a video's are a later task). */
    static boolean asksChapters(String kind) { return !MediaKind.VIDEO.equals(kind); }
}
