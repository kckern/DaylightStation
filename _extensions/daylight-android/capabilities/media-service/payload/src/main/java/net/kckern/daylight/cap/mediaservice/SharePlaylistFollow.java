package net.kckern.daylight.cap.mediaservice;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Following a YouTube playlist share on a screen: the playlist is "pl-" and eight hex digits, its items are jobs the
 * SCREEN creates as it reaches them, and the phone only follows. The phone's status poll keeps asking one question
 * ("how is this share's job?"): for a playlist the answer is the job of its CURRENT item (the one the screen holds,
 * else the first with a job), annotated with where it is in the playlist. Pure.
 */
final class SharePlaylistFollow {
    private SharePlaylistFollow() { }

    static final Pattern ID = Pattern.compile("pl-[0-9a-f]{8}");
    private static final Pattern ITEM = Pattern.compile("share:(pl-[0-9a-f]{8}):([0-9]{1,4})");
    /** The held item as either side names it: the screen's content id, or the phone's item frame without the prefix. */
    private static final Pattern HELD = Pattern.compile("(?:share:)?(pl-[0-9a-f]{8}):([0-9]{1,4})");

    /** The playlist id in {@code raw} ("pl-1a2b3c4d" or "share:pl-1a2b3c4d"), or "" when it is not one. */
    static String idOf(String raw) {
        if (raw == null) return "";
        String s = raw.startsWith("share:") ? raw.substring(6) : raw;
        return ID.matcher(s).matches() ? s : "";
    }

    /** Whether {@code contentId} is one item of a playlist share ("share:pl-<8hex>:<i>"). */
    static boolean isItem(String contentId) { return contentId != null && ITEM.matcher(contentId).matches(); }

    /** The content id of the item after {@code contentId} in its playlist, "" when it is not an item. */
    static String next(String contentId) {
        if (contentId == null) return "";
        Matcher m = ITEM.matcher(contentId);
        return m.matches() ? "share:" + m.group(1) + ":" + (Integer.parseInt(m.group(2)) + 1) : "";
    }

    /** The item index a content id like "share:pl-1a2b3c4d:3" names for this playlist, else -1. */
    static int indexOf(String held, String playlistId) {
        if (held == null) return -1;
        Matcher m = HELD.matcher(held);
        if (!m.matches() || !m.group(1).equals(playlistId)) return -1;
        return Integer.parseInt(m.group(2));
    }

    /**
     * The position in {@code items} of the current item: the one the screen holds ({@code held}), else the first with a
     * job, else the first item; -1 for no items.
     */
    static int current(JSONArray items, String playlistId, String held) {
        if (items == null || items.length() == 0) return -1;
        int wanted = indexOf(held, playlistId);
        int firstWithJob = -1;
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            if (wanted >= 0 && (it.optInt("index", -1) == wanted || (held != null && held.equals(it.optString("contentId", ""))))) return i;
            if (firstWithJob < 0 && it.has("jobId") && !it.isNull("jobId") && !it.optString("jobId", "").isEmpty()) firstWithJob = i;
        }
        return firstWithJob >= 0 ? firstWithJob : 0;
    }

    /** The job id of the item at {@code pos}, or "" when the screen has not created it yet. */
    static String jobOf(JSONArray items, int pos) {
        JSONObject it = items == null ? null : items.optJSONObject(pos);
        if (it == null || it.isNull("jobId")) return "";
        return it.optString("jobId", "");
    }

    /**
     * The answer the poll reads for a playlist: {@code job} (the current item's own status, or null when it has none yet)
     * with its playlist place; a superseded playlist reads as a failed job ("superseded"); a job not created yet reads as
     * still starting (no download to show).
     */
    static JSONObject statusFor(JSONObject playlist, int pos, JSONObject job) throws JSONException {
        JSONArray items = playlist.optJSONArray("items");
        JSONObject it = items == null ? null : items.optJSONObject(pos);
        JSONObject place = new JSONObject()
                .put("id", playlist.optString("id", ""))
                .put("index", pos)
                .put("count", playlist.optInt("count", items == null ? 0 : items.length()))
                .put("title", playlist.optString("title", ""));
        String superseded = playlist.isNull("supersededBy") ? "" : playlist.optString("supersededBy", "");
        if (!superseded.isEmpty()) {
            return new JSONObject().put("state", "failed").put("failure", "superseded").put("playlist", place)
                    .put("title", playlist.optString("title", ""));
        }
        JSONObject out = job != null ? new JSONObject(job.toString())
                : new JSONObject().put("state", "downloading").put("progress", 0).put("quickstart", true);
        if (!out.has("title") && it != null && !it.isNull("title")) out.put("title", it.optString("title", ""));
        if (!out.has("thumbnail") && it != null && !it.isNull("thumbnail")) out.put("thumbnail", it.optString("thumbnail", ""));
        if (!out.has("target") && !playlist.isNull("target")) out.put("target", playlist.optString("target", ""));
        return out.put("playlist", place);
    }
}
