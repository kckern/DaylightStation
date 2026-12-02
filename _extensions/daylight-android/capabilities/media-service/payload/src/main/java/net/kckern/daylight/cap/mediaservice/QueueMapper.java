package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.backend.Backend;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Maps queue items and play responses to tracks. Audio and video. Pure. */
final class QueueMapper {
    private static final String PLEX_STREAM = "/proxy/plex/stream/";

    private QueueMapper() { }

    static List<Track> fromQueue(JSONObject response, Backend backend, String session) {
        List<Track> out = new ArrayList<>();
        JSONArray items = response == null ? null : response.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            Track t = fromItem(items.optJSONObject(i), backend, session);
            if (t != null) out.add(t);
        }
        return out;
    }

    /** {@link #fromQueue}, without the video: a kept collection and a car never get a picture. */
    static List<Track> fromAudioQueue(JSONObject response, Backend backend, String session) {
        List<Track> out = new ArrayList<>();
        for (Track t : fromQueue(response, backend, session)) if (!t.video) out.add(t);
        return out;
    }

    /**
     * A queue item or a play response. Null when it is not audio or video, has no content id, or
     * has no stream on the backend's own origin: a stream URL is only ever one the
     * backend gave, on the backend.
     */
    static Track fromItem(JSONObject item, Backend backend, String session) {
        if (item == null) return null;
        String kind = Json.str(item, "mediaType");
        JSONObject meta = item.optJSONObject("metadata");
        // A spoken item with a picture (a talk): its mp4 is played, but it is not a video.
        boolean picture = isPicture(item);
        boolean video = !picture && ("video".equals(kind) || "hls_video".equals(kind));
        if (!picture && !video && !"audio".equals(kind)) return null;
        String id = id(item);
        String url;
        String raw = mediaUrl(item);
        // A Plex stream's offset= starts it server-side; the phone seeks instead (resumeMs).
        if (raw.contains(PLEX_STREAM)) raw = withoutParam(raw, "offset");
        try { url = backend.absolute(raw); }
        catch (RuntimeException notConfigured) { return null; }
        if (id.isEmpty() || url == null) return null;
        // The Plex proxy mints a new client for every request unless the URL names a
        // session. The play route adds one when asked; the queue route never does.
        if (url.contains(PLEX_STREAM) && !hasParam(url, "session")) {
            url += (url.indexOf('?') >= 0 ? "&" : "?") + "session=" + ContentPath.encode(session);
        }
        Track t = new Track(id, url, Json.first(Json.str(item, "title"), "Untitled"),
                Json.first(Json.str(item, "artist"), Json.str(meta, "artist"), Json.str(item, "grandparentTitle"),
                        Json.str(meta, "speaker")),
                Json.first(Json.str(item, "album"), Json.str(meta, "album"), Json.str(item, "parentTitle")),
                BrowseTree.art(backend, Json.str(item, "thumbnail")), Json.str(item, "listId"),
                Json.seconds(item, "duration"), fileVersion(item)).longForm(item.optBoolean("resumable", false));
        // The item's own format, else its media type (both say "hls_video" for Plex's HLS).
        if (video) t.video(Json.first(Json.str(item, "format"), "hls_video".equals(kind) ? kind : "", Json.str(meta, "format"),
                Json.str(meta, "contentFormat"), kind));
        // Read from home's one field; never inferred from an id or a media type.
        t.text(Json.str(meta, "textKind"));
        if (picture) t.picture();
        // When home heard its resume position (spec 5.9): only beside one.
        if (resumeMs(item) > 0) t.lastPlayedAtMs = lastPlayedAtMs(item);
        return t;
    }

    /**
     * An answer's {@code lastPlayedAt} as epoch ms; 0 when absent or not a time. Home always writes it ISO 8601
     * with the household offset ({@code 2026-11-26T21:15:00-08:00}); a stamp without an offset (a bare
     * {@code lastPlayed}) is not read, since the phone does not know home's zone.
     */
    static long lastPlayedAtMs(JSONObject item) {
        String iso = Json.str(item, "lastPlayedAt");
        if (iso.isEmpty() || iso.length() > 40) return 0;
        try { return Math.max(0, java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli()); }
        catch (RuntimeException notATime) { return 0; }
    }

    /**
     * Whether an item is a spoken item with a picture (a talk): {@code metadata.picture} and a
     * progressive {@code video} media type. The media type is required on purpose: home serves a
     * talk as its mp4 only, and {@link Track#picture()} sets the MIME {@code video/mp4}, which
     * would be wrong on an HLS stream or an mp3 rendition.
     */
    static boolean isPicture(JSONObject item) {
        JSONObject meta = item == null ? null : item.optJSONObject("metadata");
        return meta != null && meta.optBoolean("picture", false) && "video".equals(Json.str(item, "mediaType"));
    }

    /**
     * The media URL of an item: a string, or the object form some presenters give (a stream
     * proxy's {url}, {src} or {href}). "" when it has none.
     */
    static String mediaUrl(JSONObject item) {
        if (item == null) return "";
        String plain = Json.str(item, "mediaUrl");
        if (!plain.isEmpty()) return plain;
        JSONObject o = item.optJSONObject("mediaUrl");
        if (o == null) return "";
        for (String key : new String[] { "url", "src", "href" }) {
            String v = Json.str(o, key);
            if (!v.isEmpty()) return v;
        }
        return "";
    }

    /**
     * Where a queue answer starts, as an index into {@code tracks} (the answer's audio
     * items): the item at the answer's {@code startIndex}, found by id because items
     * that are not audio are dropped. -1 when the answer names no start (a show, music,
     * an older backend) or names an item that is not among the tracks.
     */
    static int startIndex(JSONObject response, List<Track> tracks) {
        if (response == null || !response.has("startIndex")) return -1;
        int at = response.optInt("startIndex", -1);
        JSONArray items = response.optJSONArray("items");
        if (items == null || at < 0 || at >= items.length()) return -1;
        String id = id(items.optJSONObject(at));
        for (int i = 0; !id.isEmpty() && i < tracks.size(); i++) {
            if (tracks.get(i).id.equals(id)) return i;
        }
        return -1;
    }

    /** The file version the backend names ("<partId>:<updatedAt>"), short and printable, or "". */
    static String fileVersion(JSONObject item) {
        JSONObject meta = item.optJSONObject("metadata");
        String v = Json.first(Json.str(item, "fileVersion"), meta == null ? "" : Json.str(meta, "fileVersion"));
        return v.length() <= 80 && v.matches("[A-Za-z0-9:._-]*") ? v : "";
    }

    /** The content id of a queue item or a play response, or "" when it has none that is one. */
    static String id(JSONObject item) {
        for (String key : new String[] { "contentId", "id", "assetId" }) {
            String id = Json.str(item, key);
            if (ContentId.valid(id)) return id;
        }
        return "";
    }

    /**
     * Where the backend says to resume, in milliseconds; 0 for the beginning. A play
     * response says resume_position; a queue item says resumePosition beside resumable.
     * Both are seconds. The player always seeks there itself: an audio stream is the file
     * (byte ranges), and a server-side start (an older backend's offset= on the URL, which
     * fromItem strips) would make the player's clock, and every progress report, count
     * from 0 instead of the real place. An item whose source said {@code resume: false} starts at 0.
     */
    static long resumeMs(JSONObject item) {
        if (item == null) return 0;
        // The source said not to resume (a queue item's resume:false): the beginning, as the web Player starts it.
        if (item.has("resume") && !item.optBoolean("resume", true)) return 0;
        long at = Json.seconds(item, "resume_position");
        if (at == 0 && item.optBoolean("resumable", false)) at = Json.seconds(item, "resumePosition");
        String mediaUrl = mediaUrl(item);
        // Another stream (a signed one) that starts at its offset is not sought again.
        if (at == 0 || (!mediaUrl.contains(PLEX_STREAM) && hasParam(mediaUrl, "offset"))) return 0;
        long duration = Json.seconds(item, "duration");
        return duration > 0 && at >= duration ? 0 : at;
    }

    /** {@code url} without the query parameter {@code name}; unchanged when it has none. */
    static String withoutParam(String url, String name) {
        if (url == null) return null;
        int q = url.indexOf('?');
        if (q < 0) return url;
        StringBuilder kept = new StringBuilder();
        for (String pair : url.substring(q + 1).split("&")) {
            if (pair.isEmpty() || pair.equals(name) || pair.startsWith(name + "=")) continue;
            kept.append(kept.length() == 0 ? "" : "&").append(pair);
        }
        return kept.length() == 0 ? url.substring(0, q) : url.substring(0, q + 1) + kept;
    }

    private static boolean hasParam(String url, String name) {
        int q = url.indexOf('?');
        if (q < 0) return false;
        for (String pair : url.substring(q + 1).split("&")) {
            if (pair.equals(name) || pair.startsWith(name + "=")) return true;
        }
        return false;
    }
}
