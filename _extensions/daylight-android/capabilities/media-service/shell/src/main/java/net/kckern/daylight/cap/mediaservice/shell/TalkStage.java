package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A conference talk's stages (spec 7): the sound and the text with a picture. Pure.
 *
 * <p>{@link Mode#BOTH} (Watch and read, the default): the picture 16:9 docked under the text
 * stage's header, the text below. {@link Mode#READ}: the text stage alone (the person hid the
 * picture, the copy is a kept one, or a screen is the target). {@link Mode#WATCH}: the picture
 * fullscreen in the existing video layout, from the Fullscreen icon or by turning a phone to
 * landscape in Watch and read. Watch is never remembered: a talk does not open fullscreen.
 *
 * <p>A talk is never a film: no small window, no video screen-on rule, no pause on leaving
 * ({@link #film}). Its video track is off whenever no surface shows it ({@link #videoTrackOn}),
 * so a talk heard in a pocket decodes sound only.
 */
final class TalkStage {
    private TalkStage() { }

    enum Mode { BOTH, READ, WATCH }

    /** What Show picture does: show it, swap the sound-only copy for the mp4 in place (online), or say it needs home (offline). */
    enum Show { PICTURE, SWAP, NEEDS_HOME }

    static final String TALK = "talk";

    /**
     * The session command Now playing sends after it attaches a surface for a talk's picture, and on
     * detach or disconnect ({@link #ARG_ON}): the service owns the video track (DaylightMediaService).
     */
    static final String ACTION_PICTURE = "net.kckern.daylight.media.PICTURE_WANTED";
    static final String ARG_ON = "on";

    /** The cache key suffix of a talk's mp4: its rendition (what Keep downloads) keeps the content id's own key. */
    static final String PICTURE_KEY = "#picture";

    /**
     * The mode a talk opens in: Read when the person hid the picture, the copy is kept (it has
     * no picture) or a screen is the target; otherwise Watch and read. {@code saved} is the
     * remembered stage ({@link TextPrefs#stageOf}); the cover is the page's stage, not the
     * picture's, so a talk left on the cover opens its text with the picture when chosen.
     */
    static Mode opening(TextPrefs.Stage saved, boolean kept, boolean remote) {
        if (kept || remote) return Mode.READ;
        return saved == TextPrefs.Stage.READ ? Mode.READ : Mode.BOTH;
    }

    /** The window turned: Watch and read goes fullscreen in landscape, fullscreen comes back to it upright. */
    static Mode onRotate(Mode mode, boolean landscape) {
        return onRotate(mode, landscape, false);
    }

    /**
     * As above; {@code wide} (two panes, 840 dp and wider): Watch and read keeps the text in the
     * main pane and the picture beside it, so landscape does not go fullscreen. Two panes win
     * over spec 7.2's landscape rule: spec 5.2 gives a window that wide the text in the main pane
     * and the supporting pane beside it (owner decision, B11 review).
     */
    static Mode onRotate(Mode mode, boolean landscape, boolean wide) {
        if (mode == Mode.BOTH && landscape && !wide) return Mode.WATCH;
        if (mode == Mode.WATCH && !landscape) return Mode.BOTH;
        return mode;
    }

    /**
     * Each render: Watch that is upright with no fullscreen asked (Exit fullscreen, Back, or the
     * phone turned back) is Watch and read again. {@code fullscreenAsked}: the Fullscreen icon was
     * tapped in portrait and the window has not turned yet.
     */
    static Mode settle(Mode mode, boolean landscape, boolean fullscreenAsked) {
        if (mode == Mode.WATCH && !landscape && !fullscreenAsked) return Mode.BOTH;
        return mode;
    }

    /**
     * The mode shown: Read whenever there is no picture to show here (a screen is the target, or
     * the stream is the sound-only rendition, as a kept copy always is), whatever was chosen.
     * Read from the stream, so a kept talk never attaches a surface before its kept status is known.
     */
    static Mode effective(Mode chosen, boolean remote, boolean pictureInStream) {
        if (remote || !pictureInStream) return Mode.READ;
        return chosen == null ? Mode.BOTH : chosen;
    }

    /**
     * Whether the talk wants a surface: Watch and read while the text stage is up, or Watch
     * (fullscreen is the cover stage's layout). {@code mode} is the {@link #effective} one.
     */
    static boolean wantsSurface(Mode mode, boolean textStageUp) {
        return mode == Mode.WATCH || (mode == Mode.BOTH && textStageUp);
    }

    /** A talk's video track is decoded only while a picture stage shows it on an attached surface. */
    static boolean videoTrackOn(Mode mode, boolean attached) {
        return attached && mode != Mode.READ;
    }

    /**
     * The service's rule for the player's video track (spec 7.1): a talk's is off unless Now playing
     * said its picture is wanted on an attached surface ({@link #ACTION_PICTURE}); every other item
     * has it (a film after a talk). Applied at every item change, when the player is built and when
     * the wish changes.
     */
    static boolean serviceTrackOn(boolean talk, boolean pictureWanted) {
        return serviceTrackOn(talk, pictureWanted, false);
    }

    /** As above; {@code pictureFailed}: the talk's picture could not be decoded, so its sound plays on alone until Try again. */
    static boolean serviceTrackOn(boolean talk, boolean pictureWanted, boolean pictureFailed) {
        return !talk || (pictureWanted && !pictureFailed);
    }

    /**
     * Whether a transition is a talk swapped to another form of itself (Show picture over the sound
     * alone: QueueController.replaceNow): the playlist changed and the item is the one that was
     * playing. Not a new start: no preload meter, no radio handoff reset, no new queue.
     */
    static boolean isSwap(boolean playlistChanged, String previousId, String newId) {
        return playlistChanged && previousId != null && !previousId.isEmpty() && previousId.equals(newId);
    }

    /** What Now playing tells the service: its picture is wanted while a picture stage shows it on an attached surface. */
    static boolean pictureWanted(Mode shown, boolean attached, boolean failed) {
        return videoTrackOn(shown, attached) && !failed;
    }

    /** The word kept in {@code stage.text.talk} for a text stage in this mode: never watch. */
    static String remembered(Mode mode) {
        return TextPrefs.word(mode == Mode.READ ? TextPrefs.Stage.READ : TextPrefs.Stage.BOTH);
    }

    /** {@code player.stage}'s word for the mode (spec 14.1). */
    static String stageWord(Mode mode) {
        switch (mode) {
            case READ: return "text";
            case WATCH: return "picture-full";
            default: return "text+picture";
        }
    }

    /**
     * The talk's sound alone (spec 7.6): the same address with {@code stream=audio}, once. The
     * payload has the same rule ({@code Track.withRendition}).
     */
    static String renditionUrl(String url) {
        if (url == null) return "";
        int hash = url.indexOf('#');
        String base = hash < 0 ? url : url.substring(0, hash);
        String frag = hash < 0 ? "" : url.substring(hash);
        int q = base.indexOf('?');
        if (q >= 0) {
            for (String pair : base.substring(q + 1).split("&")) if ("stream=audio".equals(pair)) return url;
            return base + "&stream=audio" + frag;
        }
        return base + "?stream=audio" + frag;
    }

    /** Whether the next start of a talk asks for its sound-only rendition: the remembered talk stage is Read (spec 7.5). */
    static boolean asksRendition(String saved) {
        return saved != null && TextPrefs.stageOf(saved, TALK) == TextPrefs.Stage.READ;
    }

    /**
     * Show picture: the picture when the stream has one; over the sound alone (the rendition, a kept
     * copy's too) the mp4 is swapped in place when home can be reached, else the words that the
     * picture needs home.
     */
    static Show onShowPicture(boolean online, boolean pictureInStream) {
        if (pictureInStream) return Show.PICTURE;
        return online ? Show.SWAP : Show.NEEDS_HOME;
    }

    /** The inverse of {@link #renditionUrl}: the talk's mp4 address ("" when the address is not a rendition). */
    static String pictureUrl(String url) {
        if (url == null) return "";
        int hash = url.indexOf('#');
        String base = hash < 0 ? url : url.substring(0, hash);
        String frag = hash < 0 ? "" : url.substring(hash);
        int q = base.indexOf('?');
        if (q < 0) return "";
        StringBuilder kept = new StringBuilder();
        boolean found = false;
        for (String pair : base.substring(q + 1).split("&")) {
            if ("stream=audio".equals(pair)) { found = true; continue; }
            if (pair.isEmpty()) continue;
            kept.append(kept.length() == 0 ? "?" : "&").append(pair);
        }
        return found ? base.substring(0, q) + kept + frag : "";
    }

    /** The player's cache key for a talk's stream: the mp4 its own ({@link #PICTURE_KEY}), the rendition the content id's (a kept copy is found). */
    static String cacheKey(String playKey, boolean picture) {
        return picture ? playKey + PICTURE_KEY : playKey;
    }

    /** Media3's decoder errors (PlaybackException ERROR_CODE_DECODER_INIT_FAILED .. ERROR_CODE_DECODING_FORMAT_UNSUPPORTED). */
    static final int DECODER_FIRST = 4001, DECODER_LAST = 4005;

    /**
     * A player error while a talk's picture shows: when it is a decoder's (the picture's codec)
     * and the picture has not failed already on this item, the picture is given up (its track off)
     * and the sound goes on (spec 12: "the sound goes on"). Anything else, or a second failure, is
     * the player's error as for any item.
     */
    static boolean keepsSound(int errorCode, boolean pictureShown, boolean pictureFailedAlready) {
        return pictureShown && !pictureFailedAlready && errorCode >= DECODER_FIRST && errorCode <= DECODER_LAST;
    }

    /**
     * Whether what shows is a film for the small window, leaving and the video screen-on rule:
     * a picture that is up, and never a talk's (spec 7.1: no PiP, the reading rule keeps the screen on).
     */
    static boolean film(boolean pictureUp, String textKind, boolean picture) {
        return pictureUp && !picture && !TALK.equals(textKind);
    }

}
