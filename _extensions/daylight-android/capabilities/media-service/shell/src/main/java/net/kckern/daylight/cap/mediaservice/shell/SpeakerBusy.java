package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A playlist widget's start on a hub speaker never replaces what the speaker is already
 * playing. Now playing reads the speaker's session first; when it plays (or holds paused)
 * something other than this list, the start is not sent: the speaker's own item shows, with
 * "Play <list> here" to start it anyway. Pure, so the rule has a JVM test.
 *
 * "This list" is known only as far as the hub says: its snapshot names the track
 * ({@code plex:<track>}), or the list itself ({@code plex:<list>}) when the track is not
 * known yet, or a queue item's {@code playlist.id}. A track of the same list therefore
 * reads as "something else" and the offer is shown: a second tap, never a lost song.
 */
final class SpeakerBusy {
    /** How long the offer stays up (Snack): long enough to read and decide. */
    static final long OFFER_MS = 30_000;

    private SpeakerBusy() { }

    /** @param listId the list's content id without "c:" ("plex:440630") */
    static boolean inUse(ScreenSnapshot snap, String listId) {
        if (snap == null || snap.reach != ScreenSnapshot.Reach.PLAYING_OR_PAUSED) return false;
        if (!"playing".equals(snap.state) && !"paused".equals(snap.state)) return false;
        ScreenSnapshot.Entry e = snap.currentEntry();
        if (e == null) return false;
        String id = listId == null ? "" : listId;
        return id.isEmpty() || !(id.equals(e.contentId) || id.equals(e.playlistId));
    }

    static String line(String speakerName) { return speakerName + " is playing something else"; }

    static String action(String listTitle) {
        String t = listTitle == null ? "" : listTitle.trim();
        return "Play " + (t.isEmpty() ? "this playlist" : t) + " here";
    }
}
