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

    BackendMediaApi(Backend backend, Http http) {
        this.backend = backend;
        this.http = http;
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

    /**
     * The text sources' search (readalong plan P10): the same route, asking the scripture,
     * talk, poem and hymn sources and home's words-in-the-text index. Hymns only from the
     * sing-along source (home sends Primary songs otherwise); Lookup.listed drops any that
     * still arrive.
     */
    @Override public JSONObject searchText(String text, int take) throws Exception {
        return get("search", "/api/v1/content/query/search?text=" + URLEncoder.encode(text, "UTF-8") + "&take=" + take
                + "&source=" + URLEncoder.encode("readalong,singalong,local,text", "UTF-8") + "&singalong.collection=hymn");
    }

    /**
     * GET the text route, with If-None-Match when a tag is held. 204 is none (null); 304 is
     * "what you hold is current"; a 404 that is not home's own {error:"not_found"} JSON is a
     * home without the route (routeMissing).
     */
    @Override public TextReply text(String contentId, String etag) throws Exception {
        String url = backend.url(ContentPath.of("text/item", ContentId.checked(contentId)));
        Http.Reply r = etag == null || etag.isEmpty() ? http.get(url)
                : http.get(url, java.util.Collections.singletonMap("If-None-Match", etag));
        if (r.status == 304) return new TextReply(null, etag, true);
        if (r.status == 204 || (r.ok() && r.body.trim().isEmpty())) return null;
        if (r.status == 404) throw new Refused("text", 404, !"not_found".equals(errorOf(r.body)), "");
        if (!r.ok()) throw new Refused("text", r.status);
        try {
            return new TextReply(new JSONObject(r.body), r.header("ETag"), false);
        } catch (org.json.JSONException notJson) {
            throw new Refused("text", 502);
        }
    }

    /** POST an anchor. 409 carries home's {why}; the answer is {timing} with home's new ETag as {@code etag}. */
    @Override public JSONObject textAnchor(String contentId, JSONObject body) throws Exception {
        Http.Reply r = http.postJson(backend.url(ContentPath.of("text/anchors", ContentId.checked(contentId))), body.toString());
        if (r.status == 409) {
            JSONObject refusal = parse(r.body);
            throw new Refused("text-anchor", 409, false, refusal == null ? "" : refusal.optString("why", ""));
        }
        if (r.status == 404) throw new Refused("text-anchor", 404, !"not_found".equals(errorOf(r.body)), "");
        if (!r.ok()) throw new Refused("text-anchor", r.status);
        JSONObject answer = parse(r.body);
        if (answer == null) throw new Refused("text-anchor", 502);
        String tag = r.header("ETag");
        if (tag != null && !tag.isEmpty()) answer.put("etag", tag);
        return answer;
    }

    @Override public JSONObject textBrowse(String path) throws Exception {
        return get("text-browse", "/api/v1/text/browse/" + browsePath(path));
    }

    @Override public JSONObject textCollections() throws Exception {
        return get("text-collections", "/api/v1/queue/catalog/text-collections?profile=audio-only");
    }

    /**
     * A text library path ("scripture/bom", "talk/speaker/gary-e-stevenson") as encoded
     * segments. Only plain segments: no empty one, no dot segment, at most eight.
     */
    static String browsePath(String path) {
        if (path == null || path.isEmpty() || path.length() > 200) throw new IllegalArgumentException("text path");
        String[] parts = path.split("/", -1);
        if (parts.length > 8) throw new IllegalArgumentException("text path");
        StringBuilder out = new StringBuilder();
        for (String p : parts) {
            if (!p.matches("[A-Za-z0-9][A-Za-z0-9._-]*")) throw new IllegalArgumentException("text path");
            if (out.length() > 0) out.append('/');
            out.append(ContentPath.encode(p));
        }
        return out.toString();
    }

    private static JSONObject parse(String body) {
        try { return body == null || body.trim().isEmpty() ? null : new JSONObject(body); }
        catch (org.json.JSONException notJson) { return null; }
    }

    private static String errorOf(String body) {
        JSONObject o = parse(body);
        return o == null ? "" : o.optString("error", "");
    }

    @Override public JSONObject log(JSONObject body) throws Exception {
        Http.Reply r = http.postJson(backend.url("/api/v1/play/log"), body.toString());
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
