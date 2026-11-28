package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The words of a movie, show, season and episode row on the phone (the second line, the
 * runtime, the "S1 E3" label, the watched mark). Pure: nothing here reads the network and
 * nothing throws on a missing field; a field home did not send is left out of the line.
 */
final class VideoRows {
    private static final String DOT = " · ";
    private static final Pattern SEASON_WORD = Pattern.compile("(?i)season\\s+(\\d+)");

    private VideoRows() { }

    /** movie, show, season or episode (from the item's type or its metadata's); null for anything else. */
    static String kindOf(JSONObject item) {
        if (item == null) return null;
        JSONObject meta = item.optJSONObject("metadata");
        String type = Json.first(Json.str(item, "type"), meta == null ? "" : Json.str(meta, "type")).trim().toLowerCase(Locale.ROOT);
        switch (type) {
            case "movie": case "show": case "season": case "episode": return type;
            default: return null;
        }
    }

    /** "42 min", "1 h 42 min", "2 h"; "" for no length. Rounded to the nearest minute, never below 1. */
    static String runtime(long seconds) {
        if (seconds <= 0) return "";
        long minutes = Math.max(1, (seconds + 30) / 60);
        long h = minutes / 60, m = minutes % 60;
        if (h == 0) return m + " min";
        return m == 0 ? h + " h" : h + " h " + m + " min";
    }

    /** "S1 E3"; "S2" or "E4" when only one is known; "" when neither. */
    static String episodeLabel(int season, int episode) {
        if (season > 0 && episode > 0) return "S" + season + " E" + episode;
        if (season > 0) return "S" + season;
        return episode > 0 ? "E" + episode : "";
    }

    /** Home's own line: a percent watched at or above this is watched (the media app's, and the list route's watchProgress). */
    static final int WATCHED_PERCENT = 90;

    /**
     * Watched, from what a list row really carries: the household's {@code watchProgress} (a percent;
     * 90 and up is watched) and {@code watchedDate}, with {@code isWatched}, {@code watched} and a
     * {@code playCount} above zero for sources that set them (a Plex item has playCount 0 and no
     * isWatched). A date is only a hint, and only when there is no percent: a part-watched item has one too.
     */
    static boolean watched(JSONObject item) {
        if (item == null) return false;
        if (item.optBoolean("isWatched", false) || item.optBoolean("watched", false)) return true;
        if (item.optInt("playCount", 0) > 0) return true;
        if (item.has("watchProgress") && !item.isNull("watchProgress")) return item.optDouble("watchProgress", 0) >= WATCHED_PERCENT;
        return !Json.str(item, "watchedDate").isEmpty();
    }

    /**
     * Where to resume, in seconds, or 0: {@code watchSeconds} when the row has it, else its
     * {@code watchProgress} percent of the duration. Nothing for a watched item or one barely begun.
     */
    static long resumeSec(JSONObject item) {
        if (item == null || watched(item)) return 0;
        long seconds = Math.round(item.optDouble("watchSeconds", 0));
        if (seconds > 0) return seconds;
        double percent = item.optDouble("watchProgress", 0), duration = item.optDouble("duration", 0);
        if (percent > 0 && duration > 0 && !Double.isNaN(percent) && !Double.isNaN(duration)) return Math.round(percent * duration / 100.0);
        return 0;
    }

    /** Whether the item says anything about watching at all (so "not known" is never drawn as "not watched"). */
    static boolean saysWatching(JSONObject item) {
        if (item == null) return false;
        for (String key : new String[] { "watched", "isWatched", "playCount", "watchProgress", "watchSeconds", "watchedDate" }) {
            if (item.has(key) && !item.isNull(key)) return true;
        }
        return false;
    }

    /** A season's number: its own index, else the number in "Season 3", else 0 (Specials). */
    static int seasonNumber(JSONObject season) {
        int index = season.optInt("itemIndex", 0);
        if (index > 0) return index;
        Matcher m = SEASON_WORD.matcher(Json.str(season, "title"));
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    private static String year(JSONObject item) {
        String year = Json.str(item, "year");
        return year.isEmpty() || "0".equals(year) ? "" : year;
    }

    private static String plural(int n, String one, String many) { return n + " " + (n == 1 ? one : many); }

    /** The second line of a row of this kind, from a list item's flat fields (what the list route copies onto it). */
    static String line(String kind, JSONObject item) {
        StringBuilder out = new StringBuilder();
        switch (kind == null ? "" : kind) {
            case "movie":
                join(out, year(item));
                join(out, runtime(item.optLong("duration", 0)));
                break;
            case "show": {
                join(out, year(item));
                // Plex counts a show's children as its episodes (leafCount || childCount), not its seasons.
                int episodes = item.optInt("childCount", item.optInt("leafCount", 0));
                if (episodes > 0) join(out, plural(episodes, "episode", "episodes"));
                break;
            }
            case "season": {
                int episodes = item.optInt("childCount", item.optInt("leafCount", 0));
                if (episodes > 0) join(out, plural(episodes, "episode", "episodes"));
                break;
            }
            case "episode":
                join(out, episodeLabel(item.optInt("parentIndex", 0), item.optInt("itemIndex", 0)));
                join(out, runtime(item.optLong("duration", 0)));
                break;
            default:
                break;
        }
        if (("movie".equals(kind) || "episode".equals(kind)) && watched(item)) join(out, "Watched");
        return out.toString();
    }

    private static void join(StringBuilder out, String part) {
        if (part.isEmpty()) return;
        if (out.length() > 0) out.append(DOT);
        out.append(part);
    }

    /** What TalkBack reads for a row: label, title, length (episodes); title, year (movies). */
    static String spoken(String kind, String title, JSONObject item) {
        StringBuilder out = new StringBuilder();
        if ("episode".equals(kind)) {
            String label = episodeLabel(item.optInt("parentIndex", 0), item.optInt("itemIndex", 0));
            out.append(label.isEmpty() ? title : label + ", " + title);
            String length = runtime(item.optLong("duration", 0));
            if (!length.isEmpty()) out.append(", ").append(length);
        } else {
            out.append(title);
            String year = year(item);
            if (!year.isEmpty()) out.append(", ").append(year);
        }
        if (watched(item)) out.append(", watched");
        return out.toString();
    }
}
