package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Every word Now playing says about a shared video's job, composed here from the job's state
 * and failure code. The server's own text is never shown. Pure.
 */
final class ShareWords {
    private ShareWords() { }

    /** Local failure codes: not the server's, so never from a status. */
    static final String UNREACHABLE = "unreachable";
    static final String SLOW = "slow";

    enum Actions {
        /** Try again on the same target, or Play on another. */
        RETRY_OR_MOVE,
        /** Ask again whether it is done (no retry call): home was not answering, or took too long. */
        CHECK_AGAIN,
        /** Nothing to do from here (a share too old to retry). */
        NONE
    }

    static String failure(String code, String screenName) {
        String c = code == null ? "" : code;
        switch (c) {
            case "unavailable": return "This video isn't available";
            case "fetch-failed": return "Couldn't get that video";
            case "screen-unreachable": return (screenName == null || screenName.isEmpty() ? "The screen" : screenName) + " didn't start";
            case "stale": return "That share was too old";
            case "superseded": return "Replaced by a newer share on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName);
            case "gone": return "That share is no longer there";
            case UNREACHABLE: return "Can't reach home";
            case SLOW: return "That's taking too long";
            default: return "That didn't play";
        }
    }

    /** The live line under the title while a share is on its way. */
    static String line(ShareJobState s, boolean phone, String screenName) {
        switch (s.kind) {
            case FETCHING: {
                // A quickstart share streams within about a second: no download percentage, the frame lands when the position advances.
                if (s.quickstart) return phone ? "Starting\u2026" : "Starting on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName) + "\u2026";
                int percent = Math.min(99, Math.round(s.progress * 100));
                // A screen shows its own fetch (the intro): the phone says the same thing it does.
                if (!phone) return percent <= 0 ? "Getting the video\u2026" : "Getting the video \u00b7 " + percent + "%";
                return percent <= 0 ? "Fetching…" : "Fetching " + percent + "%";
            }
            case UNREACHABLE:
                return "Can't reach home · trying again";
            case READY:
                return phone ? "Starting…" : "Starting on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName) + "…";
            case STREAMING:
                if (s.quickstart) return phone ? "Starting\u2026" : "Starting on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName) + "\u2026";
                return "Streaming instead";
            default:
                return failure(codeOf(s), screenName);
        }
    }

    /** A playlist share's second line: "1 of 24 \u00b7 <playlist title>" (the item's place is shown from 1); "" for one video. */
    /** A playlist item's place alone ("1 of 3"), or "": what fits after the status on its one line. */
    static String playlistPlace(ShareJobState s) {
        return s.playlistCount <= 0 ? "" : (s.playlistIndex + 1) + " of " + s.playlistCount;
    }

    static String playlistLine(ShareJobState s) {
        if (s.playlistCount <= 0) return "";
        String place = (s.playlistIndex + 1) + " of " + s.playlistCount;
        return s.playlistTitle.isEmpty() ? place : place + " \u00b7 " + s.playlistTitle;
    }

    /** The failure code of a failed or gone job ("" for one still going). A gone job reads as too old. */
    static String codeOf(ShareJobState s) {
        if (s.kind == ShareJobState.Kind.GONE) return "gone";
        return s.kind == ShareJobState.Kind.FAILED ? s.failure : "";
    }

    static Actions actions(String code) {
        if (UNREACHABLE.equals(code) || SLOW.equals(code)) return Actions.CHECK_AGAIN;
        if ("stale".equals(code) || "gone".equals(code) || !retrySupported()) return Actions.NONE;
        return Actions.RETRY_OR_MOVE;
    }

    /** What the frame says when nothing can be done from here. */
    static final String SHARE_AGAIN = "Share it again from the app";

    private static volatile boolean retryUnsupported;

    /** Whether the server has a retry route (until it answers "unsupported", the first time in this run of the app). */
    static boolean retrySupported() { return !retryUnsupported; }

    static void noteRetryUnsupported() { retryUnsupported = true; }

    static void resetRetryForTests() { retryUnsupported = false; }

    /** Whether the frame after this retry result still offers Try again and Play on another (a gone or unsupported one does not). */
    static boolean retryKeepsMove(String result) { return !"gone".equals(result) && !"unsupported".equals(result) && retrySupported(); }

    /** A retry the server refused for want of a screen: the picker opens so one can be chosen. */
    static boolean retryOpensPicker(String result) { return "refused".equals(result); }

    /** What a refused or failed retry says. {@code result} is the payload's share-retry result. */
    static String retryProblem(String result) {
        switch (result == null ? "" : result) {
            case "unsupported": return "Can't retry from here";
            case "gone": return "That share is no longer there";
            case "unplayable": return "That video can't play on this phone";
            case "busy": return "Too many tries, wait a minute";
            case "refused": return "Pick a screen to play it on";
            case UNREACHABLE: return "Can't reach home";
            default: return "Couldn't try again";
        }
    }
}
