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
            case UNREACHABLE: return "Can't reach home";
            case SLOW: return "That's taking too long";
            default: return "That didn't play";
        }
    }

    /** The live line under the title while a share is on its way. */
    static String line(ShareJobState s, boolean phone, String screenName) {
        switch (s.kind) {
            case FETCHING: {
                int percent = Math.min(99, Math.round(s.progress * 100));
                return percent <= 0 ? "Fetching…" : "Fetching " + percent + "%";
            }
            case UNREACHABLE:
                return "Can't reach home · trying again";
            case READY:
                return phone ? "Starting…" : "Starting on " + (screenName == null || screenName.isEmpty() ? "the screen" : screenName) + "…";
            case STREAMING:
                return "Streaming instead";
            default:
                return failure(codeOf(s), screenName);
        }
    }

    /** The failure code of a failed or gone job ("" for one still going). A gone job reads as too old. */
    static String codeOf(ShareJobState s) {
        if (s.kind == ShareJobState.Kind.GONE) return "stale";
        return s.kind == ShareJobState.Kind.FAILED ? s.failure : "";
    }

    static Actions actions(String code) {
        if (UNREACHABLE.equals(code) || SLOW.equals(code)) return Actions.CHECK_AGAIN;
        return "stale".equals(code) ? Actions.NONE : Actions.RETRY_OR_MOVE;
    }

    /** What a refused or failed retry says. {@code result} is the payload's share-retry result. */
    static String retryProblem(String result) {
        switch (result == null ? "" : result) {
            case "unsupported": return "Can't retry from here";
            case "gone": return "That share was too old";
            case "busy": return "Too many tries, wait a minute";
            case "refused": return "That screen isn't set up for sharing";
            case UNREACHABLE: return "Can't reach home";
            default: return "Couldn't try again";
        }
    }
}
