package net.kckern.daylight.cap.onetap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * The games downloaded from the household's library (the Games tab's +), oldest first, at
 * most MAX. Pure: the capability persists toJson() in the payload's state directory
 * (downloaded-games.json) and reads it back with fromJson(); the ROMs are roms/<system>/<game
 * id>.<ext> under the games folder (SurfaceSink.gameFilesDir: this app's external files folder
 * up to Android 10, Download/Daylight from Android 11, where RetroArch can still read them),
 * and the covers boxart/<action id>.<ext> in this app's external files folder. Neither needs a
 * storage permission.
 *
 * Each one joins the action catalog as a GAME action ("<system>:<absolute ROM path>"), so it
 * pins, refreshes and launches through the same paths as a configured game: line.
 */
final class DownloadedGames {
    static final int MAX = 200;
    static final int MAX_LABEL = 25;
    /** The ROM's place under the files folder, as this class writes it and nothing else. */
    private static final Pattern ROM_FILE = Pattern.compile("roms/(nes|snes|genesis|gb|gbc|gba)/[A-Za-z0-9_-]{1,96}\\.(nes|sfc|bin|gb|gbc|gba|zip)");
    private static final Pattern ART_FILE = Pattern.compile("boxart/g-[a-z0-9-]{1,30}\\.(jpg|png|webp)");

    static final class Entry {
        final String id;
        final String system;
        final String gameId;
        final String label;
        /** roms/<system>/<game id>.<ext>, under the files folder. */
        final String romFile;
        /** boxart/<id>.<ext>, or "" when the cover did not come. */
        final String artFile;
        final long bytes;
        final long atMs;

        Entry(String system, String gameId, String label, String romFile, String artFile, long bytes, long atMs) {
            this.id = idFor(system, gameId);
            this.system = system;
            this.gameId = gameId;
            this.label = label;
            this.romFile = romFile;
            this.artFile = artFile == null ? "" : artFile;
            this.bytes = bytes;
            this.atMs = atMs;
        }
    }

    private final List<Entry> entries = new ArrayList<>();

    /**
     * "g-<system>-<game id>" when that is an action id (ActionCatalog.ID); otherwise, for a
     * long id or one with capitals or underscores, "g-<system>-" and ten hex digits of the
     * SHA-256 of "<system>/<game id>". The same game always has the same id.
     */
    static String idFor(String system, String gameId) {
        String plain = "g-" + system + "-" + gameId;
        if (ActionCatalog.ID.matcher(plain).matches()) return plain;
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest((system + "/" + gameId).getBytes(StandardCharsets.UTF_8));
            StringBuilder s = new StringBuilder("g-").append(system).append('-');
            for (int i = 0; i < 5; i++) s.append(String.format("%02x", h[i]));
            return s.toString();
        } catch (Exception noSha256) {
            throw new IllegalStateException("SHA-256 is missing");
        }
    }

    /**
     * A title as an action label: plain text, at most MAX_LABEL characters. A long title is cut
     * at the last space that keeps a word whole when there is one past the middle, else at the limit.
     */
    static String labelFor(String title, String fallback) {
        String s = GameLibrary.plain(title);
        if (s.isEmpty()) s = GameLibrary.plain(fallback);
        if (s.codePointCount(0, s.length()) <= MAX_LABEL) return s;
        String cut = s.substring(0, s.offsetByCodePoints(0, MAX_LABEL));
        int space = cut.lastIndexOf(' ');
        if (space >= MAX_LABEL / 2 && !Character.isWhitespace(s.codePointAt(cut.length()))) cut = cut.substring(0, space);
        return cut.replaceAll("[\\s:;,.-]+$", "").trim();
    }

    /** The ROM file's extension for a system, or "zip" when the bytes are a zip archive. */
    static String romExtension(String system, boolean zip) {
        if (zip) return "zip";
        switch (system) {
            case "nes": return "nes";
            case "snes": return "sfc";
            case "genesis": return "bin";
            case "gb": return "gb";
            case "gbc": return "gbc";
            case "gba": return "gba";
            default: throw new IllegalArgumentException("unsupported system");
        }
    }

    static String romFile(String system, String gameId, boolean zip) {
        return "roms/" + system + "/" + gameId + "." + romExtension(system, zip);
    }

    List<Entry> all() { return Collections.unmodifiableList(entries); }

    Entry find(String id) {
        for (Entry e : entries) if (e.id.equals(id)) return e;
        return null;
    }

    boolean full() { return entries.size() >= MAX; }

    /** Adds a game, or replaces the one with its id (a download again). False when full. */
    boolean put(Entry e) {
        if (!wellFormed(e)) throw new IllegalArgumentException("not a downloaded game this app wrote");
        Entry existing = find(e.id);
        if (existing == null && full()) return false;
        if (existing != null) entries.remove(existing);
        entries.add(e);
        return true;
    }

    Entry remove(String id) {
        Entry e = find(id);
        if (e != null) entries.remove(e);
        return e;
    }

    /** The GAME action's value: the ROM's whole path, under this files folder. */
    static String actionValue(Entry e, java.io.File filesDir) {
        return e.system + ":" + new java.io.File(filesDir, e.romFile).getPath();
    }

    String toJson() {
        JSONArray games = new JSONArray();
        try {
            for (Entry e : entries) {
                games.put(new JSONObject().put("system", e.system).put("gameId", e.gameId).put("label", e.label)
                        .put("rom", e.romFile).put("art", e.artFile).put("bytes", e.bytes).put("at", e.atMs));
            }
            return new JSONObject().put("games", games).toString();
        } catch (Exception impossible) {
            return "{\"games\":[]}";
        }
    }

    /** What the file holds; an entry this class could not have written is left out. */
    static DownloadedGames fromJson(String json) {
        DownloadedGames d = new DownloadedGames();
        if (json == null) return d;
        try {
            JSONArray games = new JSONObject(json).optJSONArray("games");
            for (int i = 0; games != null && i < games.length(); i++) {
                JSONObject o = games.optJSONObject(i);
                if (o == null) continue;
                Entry e = new Entry(o.optString("system", ""), o.optString("gameId", ""), o.optString("label", ""),
                        o.optString("rom", ""), o.optString("art", ""), o.optLong("bytes", 0), o.optLong("at", 0));
                if (wellFormed(e) && (d.find(e.id) != null || !d.full())) d.put(e);
            }
        } catch (Exception notThisShape) {
            return new DownloadedGames();
        }
        return d;
    }

    static boolean wellFormed(Entry e) {
        if (!RetroArchGame.supported(e.system) || !GameLibrary.GAME_ID.matcher(e.gameId).matches()) return false;
        if (!PinnedMedia.plainLabel(e.label) || e.label.codePointCount(0, e.label.length()) > MAX_LABEL) return false;
        if (!ROM_FILE.matcher(e.romFile).matches() || !e.romFile.startsWith("roms/" + e.system + "/" + e.gameId + ".")) return false;
        return e.artFile.isEmpty() || (ART_FILE.matcher(e.artFile).matches() && e.artFile.startsWith("boxart/" + e.id + "."));
    }
}
