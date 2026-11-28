package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/**
 * The words of a film's, show's, season's or episode's page header (Phase B1): the one line
 * under the cover, whether the item has a place to resume, and the Mark words. {@code about}
 * is the payload's VideoAbout answer ({year, runtime, rating, contentRating, show, season,
 * episode, children, watched, resumeSec}), or null before home has answered. Pure.
 */
final class VideoHeader {
    private static final String DOT = " · ";

    private VideoHeader() { }

    static String byLine(String kind, String rowWords, JSONObject about) {
        String fallback = withoutWatched(rowWords == null ? "" : rowWords);
        if (about == null) return fallback;
        StringBuilder out = new StringBuilder();
        String k = MediaKind.normal(kind);
        if ("episode".equals(k)) {
            join(out, about.optString("show", ""));
            int season = about.optInt("season", 0), episode = about.optInt("episode", 0);
            join(out, season > 0 && episode > 0 ? "S" + season + " E" + episode : season > 0 ? "S" + season : episode > 0 ? "E" + episode : "");
        }
        join(out, about.optString("year", ""));
        if ("show".equals(k)) {
            int n = about.optInt("children", 0);
            if (n > 0) join(out, n + (n == 1 ? " season" : " seasons"));
        } else if ("season".equals(k)) {
            return fallback.isEmpty() ? episodes(about.optInt("children", 0)) : fallback;
        } else {
            join(out, about.optString("runtime", ""));
        }
        join(out, about.optString("contentRating", ""));
        join(out, about.optString("rating", ""));
        return out.length() == 0 ? fallback : out.toString();
    }

    private static String episodes(int n) { return n <= 0 ? "" : n + (n == 1 ? " episode" : " episodes"); }

    private static String withoutWatched(String words) {
        if (words.equals("Watched")) return "";
        return words.endsWith(DOT + "Watched") ? words.substring(0, words.length() - (DOT + "Watched").length()) : words;
    }

    private static void join(StringBuilder out, String part) {
        if (part == null || part.isEmpty()) return;
        if (out.length() > 0) out.append(DOT);
        out.append(part);
    }

    /** Whether the page says Resume: home knows a place in it and it is not marked watched. */
    static boolean started(JSONObject about) {
        return about != null && about.optLong("resumeSec", 0) > 0 && !about.optBoolean("watched", false);
    }

    /** A row's words with the Watched mark put on or taken off (after Mark watched / unwatched, before home is asked again). */
    static String rowWords(String words, boolean watched) {
        String base = withoutWatched(words == null ? "" : words);
        if (!watched) return base;
        return base.isEmpty() ? "Watched" : base + DOT + "Watched";
    }

    static String markWords(boolean watched) { return watched ? "Mark unwatched" : "Mark watched"; }
}
