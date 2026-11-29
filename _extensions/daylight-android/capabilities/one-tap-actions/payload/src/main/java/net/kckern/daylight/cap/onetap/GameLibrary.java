package net.kckern.daylight.cap.onetap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * The household's game library (GET /api/v1/emulator/library), as far as the Games tab
 * needs it: the games on a system this app can start in RetroArch (RetroArchGame.SUPPORTED),
 * each with its title and its system's name, in system order, then by title. Pure.
 *
 * The backend answers {systems: {gb: {label}}, games: [{id, system, title}], ...}; the ROM is
 * /api/v1/emulator/rom/<system>/<id> and the cover /api/v1/emulator/art/<system>/<id>/cover.
 * The URLs are built here from the two ids, never taken from the answer, so nothing in it
 * can point a download elsewhere.
 */
final class GameLibrary {
    /** A game id as the backend's safe path segment allows it. */
    static final Pattern GAME_ID = Pattern.compile("[A-Za-z0-9_-]{1,96}");
    static final int MAX_TITLE = 120;

    static final class Game {
        final String system;
        final String systemLabel;
        final String gameId;
        final String title;
        /** The system's box, width over height (the library's coverAspect; 1 when it says none). */
        final double coverAspect;

        Game(String system, String systemLabel, String gameId, String title, double coverAspect) {
            this.system = system;
            this.systemLabel = systemLabel;
            this.gameId = gameId;
            this.title = title;
            this.coverAspect = coverAspect;
        }

        String romPath() { return "/api/v1/emulator/rom/" + system + "/" + gameId; }

        String coverPath() { return "/api/v1/emulator/art/" + system + "/" + gameId + "/cover"; }
    }

    private final List<Game> games;

    private GameLibrary(List<Game> games) { this.games = Collections.unmodifiableList(games); }

    List<Game> all() { return games; }

    Game find(String system, String gameId) {
        for (Game g : games) if (g.system.equals(system) && g.gameId.equals(gameId)) return g;
        return null;
    }

    /** The backend's answer, or the compact form toJson() wrote. A game that is not whole is left out. */
    static GameLibrary parse(String json) {
        List<Game> out = new ArrayList<>();
        if (json == null) return new GameLibrary(out);
        try {
            JSONObject root = new JSONObject(json);
            JSONObject systems = root.optJSONObject("systems");
            JSONArray list = root.optJSONArray("games");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject g = list.optJSONObject(i);
                if (g == null) continue;
                String system = g.optString("system", "");
                String id = g.optString("id", "");
                String title = plain(g.optString("title", ""));
                if (!RetroArchGame.supported(system) || !GAME_ID.matcher(id).matches()) continue;
                if (title.isEmpty()) title = id;
                if (title.length() > MAX_TITLE) title = title.substring(0, MAX_TITLE).trim();
                boolean seen = false;
                for (Game other : out) seen |= other.system.equals(system) && other.gameId.equals(id);
                if (seen) continue;
                out.add(new Game(system, systemLabel(systems, system), id, title, coverAspect(systems, system)));
            }
        } catch (Exception notThisShape) {
            return new GameLibrary(new ArrayList<Game>());
        }
        Collections.sort(out, (a, b) -> {
            int bySystem = RetroArchGame.SUPPORTED.indexOf(a.system) - RetroArchGame.SUPPORTED.indexOf(b.system);
            if (bySystem != 0) return bySystem;
            return a.title.toLowerCase(Locale.ROOT).compareTo(b.title.toLowerCase(Locale.ROOT));
        });
        return new GameLibrary(out);
    }

    /** What is kept between runs: only the fields read back. */
    String toJson() {
        try {
            JSONObject systems = new JSONObject();
            JSONArray list = new JSONArray();
            for (Game g : games) {
                systems.put(g.system, new JSONObject().put("label", g.systemLabel).put("coverAspect", g.coverAspect));
                list.put(new JSONObject().put("system", g.system).put("id", g.gameId).put("title", g.title));
            }
            return new JSONObject().put("systems", systems).put("games", list).toString();
        } catch (Exception impossible) {
            return "{\"games\":[]}";
        }
    }

    /** A system's box shape (width / height) when it is a believable one, else square. */
    static double coverAspect(JSONObject systems, String system) {
        JSONObject s = systems == null ? null : systems.optJSONObject(system);
        double a = s == null ? 1.0 : s.optDouble("coverAspect", 1.0);
        return Double.isNaN(a) || a < 0.4 || a > 2.5 ? 1.0 : a;
    }

    /** The name of a system: the backend's label, else a fixed one. */
    static String systemLabel(JSONObject systems, String system) {
        JSONObject s = systems == null ? null : systems.optJSONObject(system);
        String label = s == null ? "" : plain(s.optString("label", ""));
        if (!label.isEmpty() && label.length() <= 40) return label;
        switch (system) {
            case "nes": return "NES";
            case "snes": return "Super NES";
            case "genesis": return "Sega Genesis";
            case "gb": return "Game Boy";
            case "gbc": return "Game Boy Color";
            case "gba": return "Game Boy Advance";
            default: return system;
        }
    }

    /** Control and format characters out, runs of space as one. */
    static String plain(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            int type = Character.getType(cp);
            boolean drop = type == Character.CONTROL || type == Character.FORMAT || type == Character.SURROGATE
                    || type == Character.LINE_SEPARATOR || type == Character.PARAGRAPH_SEPARATOR;
            if (Character.isWhitespace(cp)) b.append(' ');
            else if (!drop) b.appendCodePoint(cp);
            i += Character.charCount(cp);
        }
        return b.toString().replaceAll(" {2,}", " ").trim();
    }
}
