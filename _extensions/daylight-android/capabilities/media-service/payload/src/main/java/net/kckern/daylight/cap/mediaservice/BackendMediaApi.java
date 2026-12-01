package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.Http;

import org.json.JSONObject;

import java.net.URLEncoder;

/**
 * The endpoints the Media web app uses. Every path is built here from a fixed route
 * and a checked content id; nothing a caller sends is used as a path or a URL.
 */
final class BackendMediaApi implements MediaApi {
    private final Backend backend;
    private final Http http;

    /** The X-Daylight-Device play/log carries instead of the ordinary one (an emulator's, EmulatorProgress); null: the ordinary one. */
    private final String logDevice;

    BackendMediaApi(Backend backend, Http http) { this(backend, http, null); }

    BackendMediaApi(Backend backend, Http http, String logDevice) {
        this.backend = backend;
        this.http = http;
        this.logDevice = logDevice;
    }

    @Override public JSONObject rootList() throws Exception { return get("audio browse", "/api/v1/queue/catalog/audio-browse?profile=audio-only"); }

    @Override public JSONObject list(String contentId, int take, int skip) throws Exception {
        return get("list", ContentPath.of("list", contentId) + "?take=" + take + "&skip=" + skip);
    }

    @Override public JSONObject listExpanded(String contentId, int take, int skip) throws Exception {
        return get("list", ContentPath.of("list", contentId) + "/expand?take=" + take + "&skip=" + skip);
    }

    @Override public JSONObject recent(int limit) throws Exception {
        return get("recent", "/api/v1/media/household/recent?limit=" + limit);
    }

    @Override public JSONObject audioSources() throws Exception {
        return get("audio list sources", "/api/v1/queue/catalog/audio-sources?profile=audio-only");
    }

    @Override public JSONObject audioLists(String source, int cursor) throws Exception {
        return get("audio list catalog", "/api/v1/queue/catalog/audio-lists?profile=audio-only&source="
                + ContentPath.encode(source) + "&skip=" + cursor);
    }

    @Override public JSONObject queue(String contentId) throws Exception {
        return queue(contentId, false);
    }

    @Override public JSONObject queue(String contentId, boolean shuffle) throws Exception {
        return get("queue", ContentPath.of("queue", contentId) + "?profile=audio-only" + (shuffle ? "&shuffle=true" : ""));
    }

    @Override public JSONObject queueUnfiltered(String contentId, boolean shuffle) throws Exception {
        return get("queue", ContentPath.of("queue", contentId) + (shuffle ? "?shuffle=true" : ""));
    }

    @Override public JSONObject play(String contentId, boolean resume) throws Exception {
        return get("play", ContentPath.of("play", contentId) + (resume ? "" : "?resume=false"));
    }

    /**
     * The content query search route (content-catalog's router, mounted at
     * /api/v1/content). The text is one URL-encoded query parameter; it never becomes a
     * path. No mediaType or capability filter is sent: the route's capability filter
     * would drop playlists and albums, and mediaType is handed to the adapters, not
     * applied to the merged result. What comes back is filtered by BrowseTree.fromSearch.
     * Only Plex is asked (source=plex): unfiltered, the route waits for every source the
     * household has (photos, files, sing-along, Audiobookshelf), 8 s on the real phone
     * against 0.4 s for Plex alone, and none of the others is audio this player lists
     * (Audiobookshelf mirrors the Plex audiobook folders; the list source finds nothing
     * Plex does not).
     */
    @Override public JSONObject search(String text, int take) throws Exception {
        return get("search", "/api/v1/content/query/search?text=" + URLEncoder.encode(text, "UTF-8") + "&take=" + take + "&source=plex");
    }

    @Override public JSONObject log(JSONObject body) throws Exception {
        Http.Reply r = logDevice == null
                ? http.postJson(backend.url("/api/v1/play/log"), body.toString())
                : http.postJson(backend.url("/api/v1/play/log"), body.toString(),
                        java.util.Collections.singletonMap("X-Daylight-Device", logDevice));
        if (!r.ok()) throw new Refused("play/log", r.status);
        try { return r.body.isEmpty() ? new JSONObject() : new JSONObject(r.body); }
        catch (org.json.JSONException notJson) { return new JSONObject(); }
    }

    @Override public JSONObject levels(String contentId, int samples) throws Exception {
        return getOrNone("levels", ContentPath.of("track/levels", contentId) + "?samples=" + samples);
    }

    @Override public JSONObject info(String contentId) throws Exception {
        return get("info", ContentPath.of("info", contentId));
    }

    @Override public JSONObject chapters(String contentId) throws Exception {
        return getOrNone("chapters", ContentPath.of("track/chapters", contentId));
    }

    @Override public JSONObject lyrics(String contentId) throws Exception {
        return getOrNone("lyrics", ContentPath.of("track/lyrics", contentId));
    }

    /** get(), with "nothing to give" (204, or an empty 200) as null instead of a failure. */
    private JSONObject getOrNone(String route, String path) throws Exception {
        Http.Reply r = http.get(backend.url(path));
        if (r.status == 204 || (r.ok() && (r.body == null || r.body.trim().isEmpty()))) return null;
        if (!r.ok()) throw new Refused(route, r.status);
        try {
            return new JSONObject(r.body);
        } catch (Exception notJson) {
            throw new Refused(route, 502);
        }
    }

    @Override public void markWatched(String contentId, boolean watched) throws Exception {
        Http.Reply r = http.postJson(backend.url("/api/v1/media/household/watched"),
                new JSONObject().put("contentId", contentId).put("watched", watched).toString());
        if (!r.ok()) throw new Refused("watched", r.status);
    }

    @Override public JSONObject savePlaylist(String title, org.json.JSONArray items) throws Exception {
        Http.Reply r = http.postJson(backend.url("/api/v1/media/household/playlists"),
                new JSONObject().put("title", title).put("items", items).toString());
        if (!r.ok()) throw new Refused("playlists", r.status);
        try { return new JSONObject(r.body); } catch (Exception notJson) { throw new Refused("playlists", 502); }
    }

    @Override public JSONObject libraries() throws Exception { return get("libraries", "/api/v1/list/plex?take=60"); }

    @Override public JSONObject audioLibraries() throws Exception {
        return get("audio libraries", "/api/v1/queue/catalog/audio-libraries?profile=audio-only");
    }

    @Override public void hideContinue(String contentId, boolean hidden) throws Exception {
        ContentId.checked(contentId);
        Http.Reply r = hidden
                ? http.postJson(backend.url("/api/v1/media/household/continue/hide"), new JSONObject().put("contentId", contentId).toString())
                : http.delete(backend.url("/api/v1/media/household/continue/hide/" + ContentPath.encode(contentId)));
        if (!r.ok()) throw new Refused("continue hide", r.status);
    }

    @Override public JSONObject continueListening(int limit) throws Exception {
        return get("continue", "/api/v1/media/household/continue?limit=" + Math.max(1, Math.min(50, limit)));
    }

    @Override public JSONObject carryOn(int limit) throws Exception {
        return get("carry-on", "/api/v1/media/household/carry-on?limit=" + Math.max(1, Math.min(100, limit)));
    }

    @Override public JSONObject mediaSourceCheck(String contentId) throws Exception {
        Http.Reply r = http.postJson(backend.url("/api/v1/media-source/check"), new JSONObject().put("contentId", ContentId.checked(contentId)).toString());
        if (!r.ok()) throw new Refused("media-source check", r.status);
        try { return new JSONObject(r.body); } catch (Exception notJson) { throw new Refused("media-source check", 502); }
    }

    @Override public void stopPlexSession(String uuid) throws Exception {
        if (uuid == null || !uuid.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")) throw new IllegalArgumentException("session");
        Http.Reply r = http.get(backend.url("/api/v1/proxy/plex/video/:/transcode/universal/stop?session=" + uuid));
        if (!r.ok()) throw new Refused("plex session stop", r.status);
    }

    @Override public JSONObject continueReview() throws Exception {
        return get("continue review", "/api/v1/media/household/continue/review");
    }

    @Override public JSONObject decideContinueReview(String contentId, boolean all, String decision) throws Exception {
        if (!"keep".equals(decision) && !"clear".equals(decision)) throw new IllegalArgumentException("decision");
        JSONObject body = new JSONObject().put("decision", decision);
        if (all) body.put("all", true); else body.put("contentId", ContentId.checked(contentId));
        Http.Reply r = http.postJson(backend.url("/api/v1/media/household/continue/review"), body.toString());
        if (!r.ok()) throw new Refused("continue review", r.status);
        try { return new JSONObject(r.body); } catch (Exception notJson) { return new JSONObject(); }
    }

    @Override public ShareReply shareStatus(String jobId) throws Exception {
        Http.Reply r = http.get(backend.url("/api/v1/share/jobs/" + ContentPath.encode(jobId)));
        return new ShareReply(r.status, r.body, ShareReply.retryAfterMs(r.header("Retry-After")));
    }

    @Override public ShareReply sharePlaylist(String playlistId) throws Exception {
        Http.Reply r = http.get(backend.url("/api/v1/share/playlists/" + ContentPath.encode(playlistId)));
        return new ShareReply(r.status, r.body, ShareReply.retryAfterMs(r.header("Retry-After")));
    }

    @Override public ShareReply shareRetry(String jobId, String target) throws Exception {
        JSONObject body = new JSONObject();
        if (target != null && !target.isEmpty()) body.put("target", target);
        Http.Reply r = http.postJson(backend.url("/api/v1/share/jobs/" + ContentPath.encode(jobId) + "/retry"), body.toString());
        return new ShareReply(r.status, r.body);
    }

    private JSONObject get(String route, String path) throws Exception {
        Http.Reply r = http.get(backend.url(path));
        if (!r.ok()) throw new Refused(route, r.status);
        try {
            return new JSONObject(r.body);
        } catch (Exception notJson) {
            // A proxy's error page, say. The same as an answer that was refused.
            throw new Refused(route, 502);
        }
    }
}
