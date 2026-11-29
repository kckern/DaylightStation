package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.backend.Backend;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * "Continue watching" on the Play tab (Phase B2 of the phone video plan): the films and
 * episodes this household started and did not finish, from home's carry-on answer
 * (GET /api/v1/media/household/carry-on). Carry-on mixes in long audio (those rows have a
 * playContentId and a part) and next-episode offers; this keeps only video, never what is
 * finished, newest first, and says in words what is left. Continue listening is a different
 * read with different rules (listened time, a 20-minute minimum): video never goes there and
 * audio never comes here. Pure; nothing throws on a field home did not send.
 */
final class ContinueWatching {
    private ContinueWatching() { }

    /** The reason home gives a next-episode offer (an episode after the one just finished). */
    static final String NEXT_EPISODE = "next-episode";

    /**
     * The rows, newest first, at most {@code limit}. Each is {id: the play node (an episode
     * inside its season when home says which, so the season queues and the episode is where
     * it starts), contentId, kind: movie | episode, video: true, title (a film's, or an
     * episode's show), subtitle: the second line ("S1 E3 · 42 min left", "S1 E4 · Up next"),
     * label?: "S1 E3", episodeTitle?, left: "42 min left" or "", leftSec, progress: 0..1,
     * playhead, duration, upNext, art?, spoken}.
     */
    static JSONArray rows(JSONObject answer, Backend backend, int limit) throws JSONException {
        return rows(answer, backend, limit, null, null);
    }

    /**
     * {@code videoLibraries}: when it lists any, only rows in those libraries stay (a concert video in a
     * music library, a podcast typed episode, are not video the phone opens a page for). Without them,
     * {@code kinds} (home's audio library kinds) drops rows whose library it names as music, books or talks.
     */
    static JSONArray rows(JSONObject answer, Backend backend, int limit, VideoSections videoLibraries, LibraryKinds kinds) throws JSONException {
        List<JSONObject> kept = new ArrayList<>();
        List<Long> keys = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        JSONArray items = answer == null ? null : answer.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String kind = VideoRows.kindOf(item);
            if (!"movie".equals(kind) && !"episode".equals(kind)) continue;
            // Long audio carries a play id of its own and a part: not for here, whatever its type says.
            if (!Json.str(item, "playContentId").isEmpty()) continue;
            if (item.optBoolean("finished", false) || !Json.str(item, "completedAt").isEmpty()) continue;
            if (videoLibraries != null && videoLibraries.any()) { if (!videoLibraries.holds(item)) continue; }
            else if (kinds != null && kinds.knownKindOfItem(item) != null) continue;
            String id = Json.str(item, "contentId");
            String title = Json.str(item, "title");
            if (!ContentId.valid(id) || title.isEmpty() || !seen.add(id)) continue;
            kept.add(row(item, kind, id, title, backend));
            keys.add(recency(item));
        }
        // Newest first; a row with no time at all goes last. Stable, so equal rows keep home's order.
        Integer[] order = new Integer[kept.size()];
        for (int i = 0; i < order.length; i++) order[i] = i;
        java.util.Arrays.sort(order, (a, b) -> Long.compare(keys.get(b), keys.get(a)));
        JSONArray out = new JSONArray();
        for (int i = 0; i < order.length && out.length() < Math.max(0, limit); i++) out.put(kept.get(order[i]));
        return out;
    }

    /** When the row was left, as epoch milliseconds (Long.MIN_VALUE for none): the latest spot, else its own time, else (an offer) when the episode before it finished. */
    private static long recency(JSONObject item) {
        JSONArray spots = item.optJSONArray("spots");
        JSONObject spot = spots == null ? null : spots.optJSONObject(0);
        return epoch(Json.first(spot == null ? "" : Json.str(spot, "lastPlayed"), Json.str(item, "lastPlayed"), Json.str(item, "afterPlayedAt")));
    }

    /**
     * A backend timestamp as epoch ms: ISO with Z or an offset, with or without fractions, or the
     * "yyyy-MM-dd HH:mm:ss" the household store writes (read as UTC). Junk or none is Long.MIN_VALUE (last).
     */
    static long epoch(String at) {
        if (at == null || at.trim().isEmpty()) return Long.MIN_VALUE;
        String t = at.trim().replace(' ', 'T');
        try { return java.time.OffsetDateTime.parse(t).toInstant().toEpochMilli(); } catch (RuntimeException notOffset) { /* next */ }
        try { return java.time.LocalDateTime.parse(t).toInstant(java.time.ZoneOffset.UTC).toEpochMilli(); } catch (RuntimeException notLocal) { return Long.MIN_VALUE; }
    }

    private static JSONObject row(JSONObject item, String kind, String id, String title, Backend backend) throws JSONException {
        boolean episode = "episode".equals(kind);
        boolean upNext = NEXT_EPISODE.equals(Json.str(item, "reason"));
        long duration = Math.max(0, item.optLong("duration", 0));
        long playhead = Math.max(0, item.optLong("playhead", 0));
        double progress;
        if (upNext) progress = 0;
        else if (duration > 0) progress = Math.min(1.0, playhead / (double) duration);
        else progress = Math.max(0, Math.min(1.0, item.optDouble("percent", 0) / 100.0));
        long leftSec = !upNext && duration > 0 ? Math.max(0, duration - playhead) : 0;
        String left = leftSec > 0 ? VideoRows.runtime(leftSec) + " left" : "";
        String show = episode ? Json.str(item, "grandparentTitle") : "";
        String label = episode ? VideoRows.episodeLabel(item.optInt("parentIndex", 0), item.optInt("itemIndex", 0)) : "";
        String second = upNext ? "Up next" : left;
        String line = label.isEmpty() ? second : second.isEmpty() ? label : label + " · " + second;
        // The backend sends the season as a bare rating key ("900", maybe a JSON number): qualified with the episode's source.
        String parent = episode ? Json.str(item, "parentId") : "";
        if (!parent.isEmpty() && parent.indexOf(':') < 0) parent = id.substring(0, id.indexOf(':')) + ":" + parent;
        JSONObject o = new JSONObject()
                .put("id", MediaId.leaf(id, ContentId.valid(parent) ? parent : null))
                .put("contentId", id).put("kind", kind).put("video", true)
                .put("title", show.isEmpty() ? title : show).put("subtitle", line)
                .put("left", upNext ? "" : left).put("leftSec", leftSec).put("progress", progress)
                .put("playhead", playhead).put("duration", duration).put("upNext", upNext);
        if (episode && !show.isEmpty()) o.put("episodeTitle", title);
        if (!label.isEmpty()) o.put("label", label);
        String art = backend == null ? null : BrowseTree.art(backend, Json.str(item, "thumbnail"));
        if (art != null) o.put("art", art);
        StringBuilder said = new StringBuilder(show.isEmpty() ? title : show);
        if (!label.isEmpty()) said.append(", ").append(label);
        if (episode && !show.isEmpty()) said.append(", ").append(title);
        if (upNext) said.append(", up next");
        else if (leftSec > 0) said.append(", ").append(spokenLeft(leftSec)).append(" left");
        o.put("spoken", said.toString());
        return o;
    }

    /** "32 minutes", "1 hour 15 minutes", "2 hours". */
    static String spokenLeft(long seconds) {
        long minutes = Math.max(1, (seconds + 30) / 60);
        long h = minutes / 60, m = minutes % 60;
        String hours = h == 0 ? "" : h + (h == 1 ? " hour" : " hours");
        String mins = m == 0 && h > 0 ? "" : m + (m == 1 ? " minute" : " minutes");
        return hours.isEmpty() ? mins : mins.isEmpty() ? hours : hours + " " + mins;
    }
}
