package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Items that live only for the moment they were shared for (the payload has the same rule:
 * payload/Ephemeral). A {@code share:<job>} is a video someone sent to this phone: it is never
 * kept, never restored with a saved queue, never counted toward an automatic keep. Pure.
 */
final class Ephemeral {
    private Ephemeral() { }

    static boolean isShare(String id) {
        return id != null && (id.startsWith("share:") || id.startsWith("p:share:") || id.startsWith("c:share:"));
    }
}
