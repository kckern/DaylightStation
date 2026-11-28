package net.kckern.daylight.cap.mediaservice;

/**
 * Items that live only as long as the moment they were shared for. A {@code share:<job>} is
 * a video someone sent to this phone: it is never reported home as progress, never remembered
 * as heard, recent or continuing, and never kept. One test, used by every path that would
 * remember an item (the shell has the same rule: shell/Ephemeral). Pure.
 */
final class Ephemeral {
    private Ephemeral() { }

    /** Whether {@code id} (a content id, or a media id naming one) is a shared video. */
    static boolean isShare(String id) {
        if (id == null) return false;
        return id.startsWith("share:") || id.startsWith("p:share:") || id.startsWith("c:share:");
    }
}
