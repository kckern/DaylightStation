package net.kckern.daylight.cap.widgets.shell;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The Play tab's "Continue watching" rows (Phase B2), the parts that are not drawing: which
 * rows stay when one is removed or marked watched (optimistic, with Undo), whether the
 * section is drawn at all (never offline: a video does not play without home), and each
 * row's bar and cover shape. The rows themselves are the payload's (ContinueWatching). Pure.
 */
final class WatchingRows {
    private WatchingRows() { }

    /** {@code all} without the row of {@code contentId}. */
    static JSONArray without(JSONArray all, String contentId) {
        JSONArray out = new JSONArray();
        for (int i = 0; all != null && i < all.length(); i++) {
            JSONObject o = all.optJSONObject(i);
            if (o != null && !contentId.equals(o.optString("contentId"))) out.put(o);
        }
        return out;
    }

    /** {@code all} with {@code item} first, once (an Undo, or a revert after a failure). */
    static JSONArray with(JSONArray all, JSONObject item) {
        JSONArray out = new JSONArray().put(item);
        JSONArray rest = without(all, item.optString("contentId"));
        for (int i = 0; i < rest.length(); i++) out.put(rest.opt(i));
        return out;
    }

    /** The section shows only with rows and a connection: a video is never kept on the phone, so offline there is nothing to resume. */
    static boolean drawn(boolean online, JSONArray rows) {
        return online && rows != null && rows.length() > 0;
    }

    /** How far the bar fills, 0 to 1. */
    static float fill(JSONObject row) {
        return (float) Math.max(0, Math.min(1, row.optDouble("progress", 0)));
    }

    /** A bar says how far in; an "Up next" offer or a row with no place has none. */
    static boolean hasBar(JSONObject row) {
        return !row.optBoolean("upNext", false) && fill(row) > 0f;
    }

    /** An episode shows its 16:9 still; a film its poster. */
    static boolean still(JSONObject row) {
        return "episode".equals(row.optString("kind"));
    }
}
