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

    /** {@code all} with {@code item} first, once. */
    static JSONArray with(JSONArray all, JSONObject item) { return with(all, item, 0); }

    /** {@code all} with {@code item} at {@code index} (clamped), once: an Undo or a revert puts a row back where it was. */
    static JSONArray with(JSONArray all, JSONObject item, int index) {
        JSONArray rest = without(all, item.optString("contentId"));
        int at = Math.max(0, Math.min(index, rest.length()));
        JSONArray out = new JSONArray();
        for (int i = 0; i < rest.length(); i++) {
            if (i == at) out.put(item);
            out.put(rest.opt(i));
        }
        if (at >= rest.length()) out.put(item);
        return out;
    }

    /** The place of the row of {@code contentId}, or -1. */
    static int indexOf(JSONArray all, String contentId) {
        for (int i = 0; all != null && i < all.length(); i++) {
            JSONObject o = all.optJSONObject(i);
            if (o != null && contentId.equals(o.optString("contentId"))) return i;
        }
        return -1;
    }

    /**
     * Rows taken out here whose write to home may still be on its way: a refresh that crosses the
     * write would bring them back for a moment, so they are kept out of it for a few seconds.
     */
    static final class Held {
        static final long HOLD_MS = 8_000;
        private final java.util.Map<String, Long> until = new java.util.HashMap<>();

        synchronized void hold(String contentId, long nowMs) { until.put(contentId, nowMs + HOLD_MS); }

        synchronized void release(String contentId) { until.remove(contentId); }

        synchronized JSONArray filter(JSONArray rows, long nowMs) {
            until.values().removeIf(t -> t < nowMs);
            JSONArray out = new JSONArray();
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject o = rows.optJSONObject(i);
                if (o != null && !until.containsKey(o.optString("contentId"))) out.put(o);
            }
            return out;
        }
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

    /**
     * Where a tap starts, in ms: the place carry-on holds ({@code playhead}, seconds) for a row begun,
     * so the place never depends on the queue item carrying one; -1 (where home says) for an "Up next"
     * offer or a row with none.
     */
    static long resumeAtMs(JSONObject row) {
        if (row.optBoolean("upNext", false)) return -1;
        long seconds = row.optLong("playhead", 0);
        return seconds > 0 ? seconds * 1000 : -1;
    }

    /** An episode shows its 16:9 still; a film its poster. */
    static boolean still(JSONObject row) {
        return "episode".equals(row.optString("kind"));
    }
}
