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

    static String byLine(String kind, String rowWords, JSONObject about) { return byLine(kind, rowWords, about, 0); }

    /**
     * {@code loadedSeasons}: the season rows the show's page has loaded, the count when home's
     * info has none (Plex's childCount on a show is its episodes, never its seasons).
     */
    static String byLine(String kind, String rowWords, JSONObject about, int loadedSeasons) {
        String fallback = withoutWatched(rowWords == null ? "" : rowWords);
        if ("season".equals(MediaKind.normal(kind))) return "";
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
            int n = about.optInt("seasons", loadedSeasons);
            if (n > 0) join(out, n + (n == 1 ? " season" : " seasons"));
        } else if ("season".equals(k)) {
            // The count line under the header says "12 episodes · 5 h": not said twice.
            return "";
        } else {
            join(out, about.optString("runtime", ""));
        }
        // The content rating ("PG") says what it is; a bare audience score ("7.4") says nothing without its scale.
        join(out, about.optString("contentRating", ""));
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
    static boolean started(JSONObject about) { return started(about, false, 0); }

    /**
     * The page's state from the row it was opened from ({@code rowWatched}, {@code rowResumeSec}: the list
     * route's watch fields) until the about says otherwise: the about overrides only what it actually has
     * (home's info route carries no watch state at all, so an about without it never means "not watched").
     */
    static boolean watched(JSONObject about, boolean rowWatched) {
        return about != null && about.has("watched") ? about.optBoolean("watched", false) : rowWatched;
    }

    static long resumeSec(JSONObject about, long rowResumeSec, boolean watched) {
        if (watched) return 0;
        long own = about == null ? 0 : about.optLong("resumeSec", 0);
        return own > 0 ? own : Math.max(0, rowResumeSec);
    }

    static boolean started(JSONObject about, boolean rowWatched, long rowResumeSec) {
        return resumeSec(about, rowResumeSec, watched(about, rowWatched)) > 0;
    }

    /** A row's words with the Watched mark put on or taken off (after Mark watched / unwatched, before home is asked again). */
    static String rowWords(String words, boolean watched) {
        String base = withoutWatched(words == null ? "" : words);
        if (!watched) return base;
        return base.isEmpty() ? "Watched" : base + DOT + "Watched";
    }

    static String markWords(boolean watched) { return watched ? "Mark unwatched" : "Mark watched"; }
}
