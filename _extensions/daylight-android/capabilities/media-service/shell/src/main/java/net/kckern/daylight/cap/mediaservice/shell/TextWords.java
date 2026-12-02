package net.kckern.daylight.cap.mediaservice.shell;

/** Every word the reading surfaces show, exactly as spec section 12 has them. Pure. */
final class TextWords {
    private TextWords() { }

    static final String TEXT = "Text";
    static final String AA_TITLE = "Text";
    static final String LOADING = "Loading the text…";
    static final String FAILED = "Couldn't load the text";
    static final String TRY_AGAIN = "Try again";
    static final String NONE = "No text for this one";
    static final String OFFLINE_NOT_KEPT = "Offline · the text was not kept yet";
    static final String BACK_TO_READING = "Back to the reading";
    static final String UNDO = "Undo";
    static final String PLAY_FROM_HERE = "Play from here";
    static final String READING_IS_HERE = "The reading is here";
    static final String COPY = "Copy";
    static final String ANCHOR_OK = "Got it. The text follows from here.";
    static final String ANCHOR_QUEUED = "Got it. Home will hear about it later.";
    static final String ANCHOR_REFUSED = "Home did not take that. The text follows as before.";
    static final String COPIED = "Copied";
    /** A Copy that put nothing on the clipboard (no words for the block, or the clipboard refused). */
    static final String COPY_FAILED = "Couldn't copy that";
    static final String NOW_READING = "Now reading";
    static final String HIDE_PICTURE = "Hide picture";
    static final String SHOW_PICTURE = "Show picture";
    static final String FULLSCREEN = "Fullscreen";
    static final String EXIT_FULLSCREEN = "Exit fullscreen";
    static final String PICTURE_ERROR = "Couldn't play the picture";
    static final String PICTURE_OFFLINE = "The picture needs home. This copy has the sound and the text.";

    /** The seek snackbar's words for a block named {@code name} ("verse 21"); "about" unless the timing is measured. */
    static String seek(String name, TextModel.Source source) {
        return (source == TextModel.Source.MEASURED ? "Playing from " : "Playing from about ") + name;
    }

    /** The line under the header after a resume: "Resumed at verse 14" when measured, else "Resumed near verse 14". */
    static String resumed(String name, TextModel.Source source) {
        return (source == TextModel.Source.MEASURED ? "Resumed at " : "Resumed near ") + name;
    }

    /** The chip's words, with the arrow pointing at the marked block; null when there is no chip. */
    static String chip(FollowScroll.Chip chip) {
        if (chip == FollowScroll.Chip.DOWN) return "↓ " + BACK_TO_READING;
        if (chip == FollowScroll.Chip.UP) return "↑ " + BACK_TO_READING;
        return null;
    }
}
