package net.kckern.daylight.cap.mediaservice;

import org.json.JSONException;
import org.json.JSONObject;

/** One playable item (audio or video) with an absolute stream URL on the backend. */
final class Track {
    final String id;
    final String url;
    final String title;
    final String artist;
    final String album;
    final String artUrl;
    final String listId;
    final long durationMs;
    /** The file behind it at home ("<partId>:<updatedAt>"), when the backend says; "" otherwise. */
    final String fileVersion;
    /**
     * A book's part, a talk or a lecture (home calls it resumable): it keeps a place, and it
     * never crossfades, however short it is. Music is not.
     */
    boolean longForm;
    /** A film, an episode or a clip: it shows a picture. Never music or spoken. */
    boolean video;
    /** The backend's format ("audio", "video", "hls_video"), or "". */
    String format = "";
    /** The MIME type the player needs when the URL does not say (HLS), or null. */
    String mime;
    /** Home's text kind ("scripture", "talk", "poem", "hymn"): the item has words to read. "" otherwise. */
    String textKind = "";
    /**
     * A spoken item with a picture (a conference talk): never {@link #video}, so it is kept,
     * goes to a car and takes the spoken rules; its stream is an mp4.
     */
    boolean picture;
    /**
     * The share job that brought this track ("s0123456789ab"), "" for none. Set on what a {@code share:<job>} request
     * resolves to, so the phone's Starting frame knows its share has landed on a direct share's part (which plays under its
     * own id, not the share's). Metadata only: the id alone decides what is ephemeral and what progress is reported.
     */
    String shareJob = "";
    /**
     * When home last heard this track's resume position (its {@code lastPlayedAt}), epoch ms; 0 when it has no
     * resume position or home did not say. The shell steps back on a start from home's place by the time away
     * (readalong spec 5.9).
     */
    long lastPlayedAtMs;

    Track(String id, String url, String title, String artist, String album, String artUrl, String listId, long durationMs) {
        this(id, url, title, artist, album, artUrl, listId, durationMs, "");
    }

    Track(String id, String url, String title, String artist, String album, String artUrl, String listId, long durationMs,
          String fileVersion) {
        this.id = id;
        this.url = url;
        this.title = title;
        this.artist = artist;
        this.album = album;
        this.artUrl = artUrl;
        this.listId = listId;
        this.durationMs = durationMs;
        this.fileVersion = fileVersion == null ? "" : fileVersion;
    }

    /** This track at another stream address (a capped mint on a metered link): HLS, a video, everything else kept. */
    Track withHlsUrl(String newUrl) {
        Track t = new Track(id, newUrl, title, artist, album, artUrl, listId, durationMs, fileVersion).longForm(longForm).text(textKind);
        t.shareJob = shareJob;
        t.lastPlayedAtMs = lastPlayedAtMs;
        return t.video("hls_video");
    }

    /** A copy of this track, everything kept (to change a copy's fields, never a shared track's). */
    Track copy() { return withId(id); }

    /** This track under another content id (a share's own job id over the video's answer), everything else kept. */
    Track withId(String newId) {
        Track t = new Track(newId, url, title, artist, album, artUrl, listId, durationMs, fileVersion).longForm(longForm).text(textKind);
        if (video) t.video(format);
        if (picture) t.picture();
        t.mime = mime;
        t.shareJob = shareJob;
        t.lastPlayedAtMs = lastPlayedAtMs;
        return t;
    }

    /**
     * A talk's sound alone (spec 7.5, 7.6): its picture's address with {@code stream=audio} (home's
     * {@code .m4a}, the same timeline), not a picture any more, MIME {@code audio/mp4}. A track
     * with no picture is returned as it is. The shell's {@code TalkStage.renditionUrl} is the same rule.
     */
    Track withRendition() {
        if (!picture) return this;
        Track t = new Track(id, renditionUrl(url), title, artist, album, artUrl, listId, durationMs, fileVersion)
                .longForm(longForm).text(textKind);
        t.mime = "audio/mp4";
        t.shareJob = shareJob;
        t.lastPlayedAtMs = lastPlayedAtMs;
        return t;
    }

    static String renditionUrl(String url) {
        if (url == null) return "";
        int hash = url.indexOf('#');
        String base = hash < 0 ? url : url.substring(0, hash), frag = hash < 0 ? "" : url.substring(hash);
        int q = base.indexOf('?');
        if (q >= 0) {
            for (String pair : base.substring(q + 1).split("&")) if ("stream=audio".equals(pair)) return url;
            return base + "&stream=audio" + frag;
        }
        return base + "?stream=audio" + frag;
    }

    /** Marks this track as brought by share job {@code job} ("" or null: none). */
    Track sharedBy(String job) {
        shareJob = job == null ? "" : job;
        return this;
    }

    Track longForm(boolean longForm) {
        this.longForm = longForm;
        return this;
    }

    /** The four text kinds home names; anything else is not a text item. */
    static boolean isTextKind(String kind) {
        return "scripture".equals(kind) || "talk".equals(kind) || "poem".equals(kind) || "hymn".equals(kind);
    }

    /**
     * Home's text kind, when it is one of the four ("" otherwise). Scripture, a talk and a poem
     * are spoken: they keep their place and their order however short (a 63 s poem). A hymn is music.
     */
    Track text(String kind) {
        this.textKind = isTextKind(kind) ? kind : "";
        if ("scripture".equals(textKind) || "talk".equals(textKind) || "poem".equals(textKind)) this.longForm = true;
        return this;
    }

    /** A spoken item with a picture: an mp4, long-form, and not a video. */
    Track picture() {
        this.picture = true;
        this.video = false;
        this.mime = "video/mp4";
        this.longForm = true;
        return this;
    }

    /** What the backend calls this item's format: "video" (progressive) or "hls_video". */
    Track video(String format) {
        this.video = true;
        this.format = format == null ? "" : format;
        this.mime = mimeOf(this.format, url);
        return this;
    }

    /** The MIME type to hand the player for a backend format; null lets it infer from the URL. */
    static String mimeOf(String format) {
        return "hls_video".equals(format) ? "application/x-mpegURL" : null;
    }

    /**
     * As {@link #mimeOf(String)}, and a stream whose URL path ends in {@code .m3u8} is HLS even
     * when the backend calls it plain "video" (a streaming share): the player cannot always
     * infer it from a URL with a token on it.
     */
    static String mimeOf(String format, String url) {
        String known = mimeOf(format);
        if (known != null || url == null) return known;
        if (isPlaylist(path(url))) return "application/x-mpegURL";
        // A proxied stream (/api/v1/proxy/stream?src=<address>) names the real address in its src parameter.
        int q = url.indexOf('?');
        if (q >= 0) {
            for (String pair : url.substring(q + 1).split("&")) {
                if (!pair.startsWith("src=")) continue;
                try {
                    String src = java.net.URLDecoder.decode(pair.substring(4), "UTF-8");
                    if (isPlaylist(path(src))) return "application/x-mpegURL";
                } catch (java.io.UnsupportedEncodingException | IllegalArgumentException undecodable) { /* not a playlist */ }
            }
        }
        return null;
    }

    private static String path(String url) {
        int cut = url.length();
        for (char stop : new char[] { '?', '#' }) { int i = url.indexOf(stop); if (i >= 0 && i < cut) cut = i; }
        return url.substring(0, cut);
    }

    private static boolean isPlaylist(String path) { return path.toLowerCase(java.util.Locale.ROOT).endsWith(".m3u8"); }

    JSONObject toJson() throws JSONException {
        JSONObject o = new JSONObject().put("id", id).put("url", url).put("title", title).put("durationMs", durationMs);
        if (!artist.isEmpty()) o.put("artist", artist);
        if (!album.isEmpty()) o.put("album", album);
        if (artUrl != null) o.put("artUrl", artUrl);
        if (!listId.isEmpty()) o.put("listId", listId);
        if (!fileVersion.isEmpty()) o.put("fileVersion", fileVersion);
        if (longForm) o.put("longForm", true);
        if (video) o.put("video", true);
        if (!textKind.isEmpty()) o.put("textKind", textKind);
        if (picture) o.put("picture", true);
        if (!format.isEmpty()) o.put("format", format);
        if (mime != null) o.put("mime", mime);
        if (!shareJob.isEmpty()) o.put("shareJob", shareJob);
        if (lastPlayedAtMs > 0) o.put("lastPlayedAtMs", lastPlayedAtMs);
        return o;
    }
}
