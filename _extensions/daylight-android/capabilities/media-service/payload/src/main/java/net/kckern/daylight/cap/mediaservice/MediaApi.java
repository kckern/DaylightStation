package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

/** The backend calls the media service makes. An interface so tests can fake it. */
interface MediaApi {
    /** A request the backend answered with a status that is not 2xx. The message is the route and the status, never an id. */
    final class Refused extends java.io.IOException {
        final int status;
        Refused(String route, int status) {
            super(route + " answered " + status);
            this.status = status;
        }
    }

    JSONObject rootList() throws Exception;
    JSONObject list(String contentId, int take, int skip) throws Exception;
    /**
     * GET /api/v1/list/&lt;source&gt;/&lt;id&gt;/expand: a season's real episodes. Without
     * {@code expand} the list route wraps a season as one show item (list.mjs, the
     * "season-as-show" wrapping); the media web app asks with it for the same reason.
     */
    default JSONObject listExpanded(String contentId, int take, int skip) throws Exception { return list(contentId, take, skip); }
    JSONObject recent(int limit) throws Exception;
    JSONObject audioSources() throws Exception;
    JSONObject audioLists(String source, int cursor) throws Exception;
    JSONObject queue(String contentId) throws Exception;
    default JSONObject queue(String contentId, boolean shuffle) throws Exception {
        return queue(contentId);
    }
    /**
     * The queue with no profile: video items too (a show's episodes, a mixed folder). Asked only
     * when the audio-only queue held nothing to play, so music and books resolve exactly as before.
     */
    default JSONObject queueUnfiltered(String contentId, boolean shuffle) throws Exception {
        return queue(contentId, shuffle);
    }
    JSONObject play(String contentId, boolean resume) throws Exception;
    /** GET /api/v1/content/query/search?text=&take=. text is already cut and cleaned (BrowseTree.searchText). */
    JSONObject search(String text, int take) throws Exception;
    /** POST /api/v1/play/log; the backend's answer (empty when it sent none). */
    JSONObject log(JSONObject body) throws Exception;
    /**
     * GET /api/v1/track/levels/<source>/<id>?samples=N: the loudness curve (0..1 per sample)
     * and audio quality of one track, or null when the backend has neither (204).
     */
    default JSONObject levels(String contentId, int samples) throws Exception { return null; }
    /** GET /api/v1/track/lyrics/<source>/<id>: {synced, lines:[{ms,text}], provider}, or null for none (204). */
    default JSONObject lyrics(String contentId) throws Exception { return null; }

    /** GET /api/v1/track/chapters/<source>/<id>: {chapters:[{startMs,endMs,title}], durationMs, provider}, or null for none (204). */
    default JSONObject chapters(String contentId) throws Exception { return null; }
    /** GET /api/v1/info/<source>/<id>: an item's details (a track's albumId is in its metadata). */
    default JSONObject info(String contentId) throws Exception { return null; }
    /** The Plex libraries (the list endpoint's top level): the library browser's first level. */
    default JSONObject libraries() throws Exception { return null; }
    /** Marks an item finished (or not) for the household: the web's "mark watched". */
    default void markWatched(String contentId, boolean watched) throws Exception { }
    /**
     * GET /api/v1/queue/catalog/audio-libraries?profile=audio-only: the audio libraries and
     * what each holds, {items:[{id, title, sectionId, kind}]}. A home older than the route
     * answers 404 (Refused).
     */
    default JSONObject audioLibraries() throws Exception { throw new Refused("audio libraries", 404); }
    /**
     * Continue listening's hide: POST /api/v1/media/household/continue/hide {contentId}, or
     * (hidden false, Undo) DELETE /api/v1/media/household/continue/hide/<contentId>.
     */
    default void hideContinue(String contentId, boolean hidden) throws Exception { throw new Refused("continue hide", 404); }
    /**
     * POST /api/v1/media/household/playlists: a queue saved as a household list, items in
     * order ({id, title}). The backend's answer ({ok, id: "menu:<name>", title, count}).
     */
    default JSONObject savePlaylist(String title, org.json.JSONArray items) throws Exception { throw new Refused("playlists", 501); }
    /**
     * GET /api/v1/media/household/continue?limit=N: Continue listening, one truth for the
     * phone, the car and the web (lookup spec §13): one row per book or series, heard for at
     * least the household's minimum. {items:[{contentId, playContentId, title, byline,
     * thumbnail, partTitle, partIndex, partCount, playhead, duration, remainingSec,
     * listenedSec, lastPlayed, legacy}], reviewCount, minListenedMin}. A home older than the
     * route answers 404 (Refused).
     */
    default JSONObject continueListening(int limit) throws Exception { throw new Refused("continue", 404); }
    /**
     * GET /api/v1/media/household/carry-on?limit=N: what this household left unfinished on any
     * device, video and long audio mixed ({items:[{contentId, type, title, playhead, duration,
     * percent, lastPlayed, thumbnail, parentTitle, parentIndex, grandparentTitle, itemIndex,
     * parentId, finished, completedAt, reason, spots}], nowOn}); a next-episode offer has reason
     * "next-episode". Continue watching keeps the movies and episodes (ContinueWatching). A home
     * older than the route answers 404 (Refused).
     */
    default JSONObject carryOn(int limit) throws Exception { throw new Refused("carry-on", 404); }
    /**
     * POST /api/v1/media-source/check {contentId}: asks home whether a media file is readable and, if
     * not, to repair it (ops:docs media-source-healing). {state: readable|unreadable|missing|unknown, steps}.
     */
    default JSONObject mediaSourceCheck(String contentId) throws Exception { throw new Refused("media-source check", 404); }

    /** GET /api/v1/proxy/plex/video/:/transcode/universal/stop?session=<uuid>: ends a Plex HLS transcode session. */
    default void stopPlexSession(String uuid) throws Exception { throw new Refused("plex session stop", 404); }

    /** GET /api/v1/media/household/continue/review: the older entries (no listened time) still to decide. */
    default JSONObject continueReview() throws Exception { throw new Refused("continue review", 404); }
    /**
     * POST /api/v1/media/household/continue/review {contentId, decision} or {all:true,
     * decision:"clear"}: keep or clear an older entry. Answers {decided:[ids], decision}.
     */
    default JSONObject decideContinueReview(String contentId, boolean all, String decision) throws Exception {
        throw new Refused("continue review", 404);
    }

    /**
     * GET /api/v1/share/jobs/<id>: a shared video's job, whatever the status (a 404 says
     * {state:"gone"}). Not thrown on a non-2xx; only a transport failure throws.
     */
    default ShareReply shareStatus(String jobId) throws Exception { throw new Refused("share", 404); }

    /** GET /api/v1/share/playlists/<pl-id>: a YouTube playlist share (its items and their jobs), or 404 {state:'gone'}. */
    default ShareReply sharePlaylist(String playlistId) throws Exception { throw new Refused("share", 404); }

    /** POST /api/v1/share/jobs/<id>/retry {target?}: the new (or same) job, or why not. Same contract as {@link #shareStatus}. */
    default ShareReply shareRetry(String jobId, String target) throws Exception { throw new Refused("share retry", 404); }
}
