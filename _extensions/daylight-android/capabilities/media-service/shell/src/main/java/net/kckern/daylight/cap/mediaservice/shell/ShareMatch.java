package net.kckern.daylight.cap.mediaservice.shell;

/**
 * Whether a player holds ONE share: the one Now playing was handed (its job, or its playlist) and, once known, the
 * video's own content id the screen plays for it (__docs/reference/core/share.md, "Shares play the video's own id").
 *
 * <ul>
 *   <li>A screen plays the video's own id ({@code youtube:<id>}) with the share as metadata ({@code currentItem.share},
 *       {@link ShareRef}). It holds a single share when that metadata names the share's job and the id is the share's
 *       own (when known); an item of a shared playlist when the metadata names the playlist (its items are the videos'
 *       own ids, each with its place).</li>
 *   <li>The same video from a menu carries no share and is never the share, however its id reads.</li>
 *   <li>A legacy id ({@code share:<job>}, {@code share:pl-<id>[:<i>]}) names its share itself: an older screen, and
 *       this phone's own player, which plays a share under its job's id (Ephemeral).</li>
 *   <li>A direct share (a Libby book) plays as the book's parts under their own ids, on a screen and on this phone (the
 *       payload marks each part with the job, NodeItems puts it in the item's metadata): a part of the share's own id
 *       with this share's job is the share.</li>
 * </ul>
 * Immutable. Pure.
 */
final class ShareMatch {
    /** The single share's job ("" for a playlist share). */
    final String jobId;
    /** The playlist share's id ("" for a single share). */
    final String playlistId;
    /** The video's (or the playlist's) own content id; "" until the hand-off or the status names it. */
    final String contentId;

    private ShareMatch(String jobId, String playlistId, String contentId) {
        this.jobId = jobId == null ? "" : jobId;
        this.playlistId = playlistId == null ? "" : playlistId;
        this.contentId = contentId == null ? "" : contentId;
    }

    /** For a hand-off id ("s…" or "pl-…") and the share's own content id ("" when not known). */
    static ShareMatch of(String handOffId, String contentId) {
        String id = handOffId == null ? "" : handOffId;
        boolean playlist = id.startsWith("pl-");
        return new ShareMatch(playlist ? "" : id, playlist ? id : "", net.kckern.daylight.shellkit.ShareHandoff.contentId(contentId));
    }

    boolean playlist() { return !playlistId.isEmpty(); }

    /** The share's legacy content id ("share:<job>" or "share:pl-<id>"). */
    String legacyId() { return "share:" + (playlist() ? playlistId : jobId); }

    /**
     * Whether the player's current item (its media id, and the share its metadata names, or null) is this share.
     */
    boolean holds(String mediaId, ShareRef held) {
        if (mediaId == null || mediaId.isEmpty()) return false;
        for (String part : mediaId.split("\\|")) {
            String bare = bare(part);
            if (bare.equals(legacyId())) return true;
            ShareRef legacy = ShareRef.ofLegacy(bare);
            if (legacy != null && (playlist() ? legacy.playlistId.equals(playlistId) : legacy.jobId.equals(jobId) && !legacy.playlist())) return true;
        }
        if (held == null) return false;
        if (playlist()) return held.playlistId.equals(playlistId);
        if (held.playlist() || !held.jobId.equals(jobId)) return false;
        String own = bare(mediaId.split("\\|")[0]);
        // A direct share's own id is a container (a Libby book, "libby:loan/1/2"): it plays as its parts, each under its
        // own id below the book's ("libby:loan/1/2/part/b") with this share's job as metadata.
        return contentId.isEmpty() || contentId.equals(own) || own.startsWith(contentId + "/");
    }

    private static String bare(String id) {
        String t = id == null ? "" : id.trim();
        return t.length() > 2 && t.charAt(1) == ':' && (t.charAt(0) == 'c' || t.charAt(0) == 'p') ? t.substring(2) : t;
    }

    @Override public String toString() { return (playlist() ? playlistId : jobId) + (contentId.isEmpty() ? "" : " " + contentId); }
}
