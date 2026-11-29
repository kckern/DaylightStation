package net.kckern.daylight.cap.mediaservice.shell;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * What this phone already knew of a share it started on a screen (the hand-off's cover and
 * channel · provider), kept for the remote Now playing of that screen: the screen's snapshot does not
 * carry them yet, and a known thing is not asked for again. Pure; bounded.
 */
final class ScreenShareHint {
    final String art, byline;

    private ScreenShareHint(String art, String byline) {
        this.art = art == null ? "" : art;
        this.byline = byline == null ? "" : byline;
    }

    private static final Map<String, ScreenShareHint> HINTS = new LinkedHashMap<String, ScreenShareHint>() {
        @Override protected boolean removeEldestEntry(Map.Entry<String, ScreenShareHint> eldest) { return size() > 20; }
    };

    private static java.io.File store;
    private static boolean loaded;

    /** Keeps the hints in this file (cap 20, newest last) so they outlive the process: a share's cover and by-line last as long as its job. */
    static synchronized void persistTo(java.io.File file) {
        store = file;
        loaded = false;
    }

    static synchronized void put(String contentId, String art, String byline) {
        if (contentId == null || !contentId.startsWith("share:")) return;
        load();
        HINTS.remove(contentId);
        HINTS.put(contentId, new ScreenShareHint(art, byline));
        save();
    }

    static synchronized ScreenShareHint of(String contentId) {
        if (contentId == null) return null;
        load();
        return HINTS.get(contentId);
    }

    static synchronized void clearForTests() { HINTS.clear(); store = null; loaded = false; }

    private static void load() {
        if (loaded || store == null) return;
        loaded = true;
        try {
            if (!store.isFile()) return;
            org.json.JSONArray rows = new org.json.JSONArray(new String(java.nio.file.Files.readAllBytes(store.toPath()), java.nio.charset.StandardCharsets.UTF_8));
            for (int i = 0; i < rows.length(); i++) {
                org.json.JSONObject r = rows.optJSONObject(i);
                String id = r == null ? "" : r.optString("id", "");
                if (id.startsWith("share:") && !HINTS.containsKey(id)) HINTS.put(id, new ScreenShareHint(r.optString("art", ""), r.optString("by", "")));
            }
        } catch (Exception unreadable) {
            // A hint is a convenience: an unreadable file is an empty one.
        }
    }

    private static void save() {
        if (store == null) return;
        try {
            org.json.JSONArray rows = new org.json.JSONArray();
            for (Map.Entry<String, ScreenShareHint> e : HINTS.entrySet()) {
                rows.put(new org.json.JSONObject().put("id", e.getKey()).put("art", e.getValue().art).put("by", e.getValue().byline));
            }
            java.nio.file.Files.write(store.toPath(), rows.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (Exception cannotWrite) {
            // Kept in memory still.
        }
    }

    /**
     * The key a remote item's hint is kept under: a single share's legacy id ("share:<job>"), whether the screen shows it
     * under that id or under the video's own id with the share as metadata; any other item its own id.
     */
    static String keyOf(ScreenSnapshot.Entry e) {
        ShareRef s = e.shareOf();
        return s != null && !s.playlist() && !s.jobId.isEmpty() ? "share:" + s.jobId : e.contentId;
    }

    /** The hint for a remote item (keyOf), or null. */
    static ScreenShareHint of(ScreenSnapshot.Entry e) { return e == null ? null : of(keyOf(e)); }

    /** The by-line of a remote item: what the snapshot says ("channel · Provider"), else the hand-off's, else the screen's name. */
    static String byline(ScreenSnapshot.Entry e, String screenName) {
        // An item of a playlist names its playlist and its place: "3 of 24 \u00b7 Piano lessons".
        if (e.playlistCount > 0) {
            String place = (e.playlistIndex + 1) + " of " + e.playlistCount;
            return e.playlistTitle.isEmpty() ? place : place + " \u00b7 " + e.playlistTitle;
        }
        if (!e.channel.isEmpty()) {
            String p = providerName(e.provider);
            return p.isEmpty() ? e.channel : e.channel + " \u00b7 " + p;
        }
        ScreenShareHint h = of(e);
        return h != null && !h.byline.isEmpty() ? h.byline : screenName;
    }

    /** The cover: this phone's own preview art for its share (the snapshot's route may not serve it yet), else the snapshot's. */
    static String art(ScreenSnapshot.Entry e) {
        ScreenShareHint h = of(e);
        return h != null && !h.art.isEmpty() ? h.art : e.thumbnail;
    }

    /** "youtube" as "YouTube"; any other word with its first letter capitalised; "" for none. */
    static String providerName(String provider) {
        if (provider == null || provider.trim().isEmpty()) return "";
        String p = provider.trim().toLowerCase(Locale.ROOT);
        if (p.equals("youtube")) return "YouTube";
        return p.substring(0, 1).toUpperCase(Locale.ROOT) + p.substring(1);
    }
}
