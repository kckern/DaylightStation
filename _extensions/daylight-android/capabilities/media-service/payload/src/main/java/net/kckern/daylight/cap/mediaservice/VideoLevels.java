package net.kckern.daylight.cap.mediaservice;

/** The kinds of level the phone asks for as video (browse's {@code kind}); anything else is read as audio, as the car reads it. Pure. */
final class VideoLevels {
    private VideoLevels() { }

    /** The level's video kind (library-movies, library-shows, show, season), or null for an audio level. */
    static String of(String kind) {
        if (kind == null) return null;
        switch (kind) {
            case "library-movies": case "library-shows": case "show": case "season": return kind;
            default: return null;
        }
    }
}
