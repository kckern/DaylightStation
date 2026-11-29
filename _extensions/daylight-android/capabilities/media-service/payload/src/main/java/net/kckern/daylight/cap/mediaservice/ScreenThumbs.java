package net.kckern.daylight.cap.mediaservice;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.function.UnaryOperator;

/**
 * A screen's snapshot names a playlist item's thumbnail by a backend path ("/api/v1/share/playlists/<pl>/items/<i>/thumbnail",
 * relayed by the backend): the phone's image loader needs an address, so each such path is made absolute (the backend's own
 * origin) in the current item and the queue. Anything already absolute, or not a backend path, stays. Pure.
 */
final class ScreenThumbs {
    private ScreenThumbs() { }

    static JSONObject absolutize(JSONObject reply, UnaryOperator<String> absolute) {
        if (reply == null) return null;
        JSONObject snap = reply.optJSONObject("snapshot");
        if (snap == null) return reply;
        fix(snap.optJSONObject("currentItem"), absolute);
        JSONObject queue = snap.optJSONObject("queue");
        JSONArray items = queue == null ? null : queue.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) fix(items.optJSONObject(i), absolute);
        return reply;
    }

    private static void fix(JSONObject item, UnaryOperator<String> absolute) {
        if (item == null) return;
        String t = item.optString("thumbnail", "");
        if (!t.startsWith("/api/")) return;
        String full = null;
        try { full = absolute.apply(t); } catch (RuntimeException notConfigured) { /* keep the path */ }
        if (full != null && full.startsWith("https://")) {
            try { item.put("thumbnail", full); } catch (org.json.JSONException impossible) { /* a plain key */ }
        }
    }
}
