package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.backend.Backend;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * A movie's, show's, season's or episode's page header, from home's info answer (GET
 * /api/v1/info/plex/&lt;id&gt;): the summary, year, runtime, rating and cover. Every field is
 * read from the answer's top level or its metadata, and one that is missing is left out, so a
 * page never says "null" or "0". Pure.
 *
 * <p>{title, kind?, summary?, year?, durationSec?, runtime?, rating?, contentRating?, art?, show?,
 * season?, episode?, children? (a season's episodes), seasons? (a show's), watched? and resumeSec? only when the
 * answer has any watch state}.
 */
final class VideoAbout {
    private VideoAbout() { }

    private static String pick(JSONObject info, JSONObject meta, String key) {
        return Json.first(Json.str(info, key), Json.str(meta, key));
    }

    static JSONObject of(JSONObject info, Backend backend) throws JSONException {
        JSONObject out = new JSONObject();
        if (info == null) return out;
        JSONObject meta = info.optJSONObject("metadata");
        String title = Json.str(info, "title");
        if (!title.isEmpty()) out.put("title", title);
        String kind = VideoRows.kindOf(info);
        if (kind != null) out.put("kind", kind);
        String summary = pick(info, meta, "summary").trim();
        if (!summary.isEmpty()) out.put("summary", summary);
        String year = pick(info, meta, "year");
        if (!year.isEmpty() && !"0".equals(year)) out.put("year", year);
        long duration = Math.round(Math.max(info.optDouble("duration", 0), meta == null ? 0 : meta.optDouble("duration", 0)));
        if (duration > 0) out.put("durationSec", duration).put("runtime", VideoRows.runtime(duration));
        double rating = Math.max(info.optDouble("rating", 0), meta == null ? 0 : meta.optDouble("rating", 0));
        if (rating > 0 && !Double.isNaN(rating)) {
            String r = String.format(java.util.Locale.ROOT, "%.1f", rating);
            out.put("rating", r.endsWith(".0") ? r.substring(0, r.length() - 2) : r);
        }
        String contentRating = pick(info, meta, "contentRating");
        if (!contentRating.isEmpty()) out.put("contentRating", contentRating);
        String art = backend == null ? null : BrowseTree.art(backend, Json.first(Json.str(info, "thumbnail"), Json.str(info, "image")));
        if (art != null) out.put("art", art);
        String show = pick(info, meta, "grandparentTitle");
        if (!show.isEmpty() && "episode".equals(kind)) out.put("show", show);
        int season = (int) Math.max(info.optDouble("parentIndex", 0), meta == null ? 0 : meta.optDouble("parentIndex", 0));
        if (season > 0 && "episode".equals(kind)) out.put("season", season);
        int episode = Math.max(info.optInt("itemIndex", 0), meta == null ? 0 : meta.optInt("itemIndex", 0));
        if (episode > 0 && "episode".equals(kind)) out.put("episode", episode);
        // A show's childCount is its episodes; its seasons are metadata.seasonCount (the info path only).
        // A season's childCount is its episodes, which is right.
        if ("show".equals(kind)) {
            int seasons = Math.max(info.optInt("seasonCount", 0), meta == null ? 0 : meta.optInt("seasonCount", 0));
            if (seasons > 0) out.put("seasons", seasons);
        } else {
            int children = Math.max(info.optInt("childCount", 0), meta == null ? 0 : meta.optInt("childCount", 0));
            if (children > 0) out.put("children", children);
        }
        // Watch state only when the answer has any: the info route has none, and "unknown" must not read as
        // "not watched" (the page takes it from the row it was opened from).
        JSONObject merged = new JSONObject();
        if (meta != null) for (java.util.Iterator<String> k = meta.keys(); k.hasNext(); ) { String key = k.next(); merged.put(key, meta.get(key)); }
        for (java.util.Iterator<String> k = info.keys(); k.hasNext(); ) { String key = k.next(); if (!"metadata".equals(key)) merged.put(key, info.get(key)); }
        if (VideoRows.saysWatching(merged)) {
            boolean watched = VideoRows.watched(merged);
            out.put("watched", watched);
            long place = VideoRows.resumeSec(merged);
            if (place > 0) out.put("resumeSec", place);
        }
        return out;
    }
}
