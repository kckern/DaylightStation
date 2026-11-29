package net.kckern.daylight.cap.onetap;

import java.io.File;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * A game: action, "<system>:<rom file>", as the start of RetroArch on that ROM with that
 * system's core. Pure. RetroArch is the buildbot's build, never the Play Store one: the
 * 32-bit com.retroarch.ra32 (the game tablet) or, where the CPU runs 64-bit code only (a
 * phone with a Snapdragon 8 Gen 3 or later), com.retroarch.aarch64. Its cores and config
 * live under its own package, so the extras are made for the one installed (extras(pkg)).
 *
 * A configured line names a ROM in /sdcard/Games/<folder>. A game downloaded from the
 * household's library (DownloadedGames) is "<system>:<absolute path>", a file under
 * roms/ in this app's own external files folder; it is never read from a settings line
 * (of() refuses a path), and forAction() starts it only when the path is inside that folder.
 *
 * The cores are the ones RetroArch's Online Updater put
 * in its own folder; the config is the one RetroArch writes, which turns on the per-core
 * overrides that carry each system's bezel and shader. The layout is the game tablet's
 * (__docs/runbooks/android/game-tablet.md).
 */
final class RetroArchGame {
    static final String PACKAGE = "com.retroarch.ra32";
    /** The builds a game may start in, in the order they are preferred. */
    static final java.util.List<String> PACKAGES = java.util.Collections.unmodifiableList(
            java.util.Arrays.asList(PACKAGE, "com.retroarch.aarch64"));
    static final String ACTIVITY = "com.retroarch.browser.retroactivity.RetroActivityFuture";
    private static final String GAMES = "/storage/emulated/0/Games/";

    /** system -> { ROM folder, core }. */
    private static final Map<String, String[]> SYSTEMS;
    static {
        Map<String, String[]> m = new HashMap<>();
        m.put("nes", new String[] { "NES", "fceumm" });
        m.put("snes", new String[] { "SNES", "snes9x" });
        m.put("genesis", new String[] { "Genesis", "genesis_plus_gx" });
        m.put("gb", new String[] { "GB", "gambatte" });
        m.put("gbc", new String[] { "GB", "gambatte" });
        m.put("gba", new String[] { "GBA", "mgba" });
        SYSTEMS = Collections.unmodifiableMap(m);
    }
    /** A file name as ROM sets write them: no separator, not only dots. */
    private static final Pattern ROM = Pattern.compile("[A-Za-z0-9 ._()\\[\\]!,'&+#-]{1,160}");

    /** The systems RetroArch here has a core for, in the order the Games tab lists them. */
    static final java.util.List<String> SUPPORTED = java.util.Collections.unmodifiableList(
            java.util.Arrays.asList("nes", "snes", "genesis", "gb", "gbc", "gba"));

    static boolean supported(String system) { return system != null && SYSTEMS.containsKey(system); }

    private final String core;
    /** The ROM's whole path, as RetroArch is handed it. */
    private final String romPath;

    private RetroArchGame(String core, String romPath) {
        this.core = core;
        this.romPath = romPath;
    }

    /** Throws IllegalArgumentException, without repeating the value, when it is not "<system>:<rom file>". */
    static RetroArchGame of(String value) {
        int colon = value == null ? -1 : value.indexOf(':');
        if (colon < 0) throw new IllegalArgumentException("game: needs <system>:<rom file>");
        String[] system = SYSTEMS.get(value.substring(0, colon));
        if (system == null) throw new IllegalArgumentException("game: system must be nes, snes, genesis, gb, gbc or gba");
        String rom = value.substring(colon + 1);
        if (!ROM.matcher(rom).matches() || rom.replace(".", "").isEmpty()) {
            throw new IllegalArgumentException("game: needs a ROM file name in /sdcard/Games, with no folder");
        }
        return new RetroArchGame(system[1], GAMES + system[0] + "/" + rom);
    }

    /**
     * A downloaded game: "<system>:<absolute path>". The path must be a file name under
     * <filesDir>/roms/, after its links and dots are resolved; anything else throws, without
     * repeating the path.
     */
    static RetroArchGame downloaded(String system, String romPath, File filesDir) {
        String[] s = SYSTEMS.get(system);
        if (s == null) throw new IllegalArgumentException("game: system must be nes, snes, genesis, gb, gbc or gba");
        if (filesDir == null) throw new IllegalArgumentException("game: this app has no files folder for downloaded games");
        if (romPath == null || !romPath.startsWith("/")) throw new IllegalArgumentException("game: a downloaded game needs a whole path");
        File rom = new File(romPath);
        if (!ROM.matcher(rom.getName()).matches() || rom.getName().replace(".", "").isEmpty()) {
            throw new IllegalArgumentException("game: the downloaded ROM's file name is not usable");
        }
        try {
            String root = new File(filesDir, "roms").getCanonicalPath() + File.separator;
            if (!rom.getCanonicalPath().startsWith(root)) throw new IllegalArgumentException("game: a downloaded ROM must be in this app's roms folder");
        } catch (java.io.IOException unresolvable) {
            throw new IllegalArgumentException("game: the downloaded ROM's path does not resolve");
        }
        return new RetroArchGame(s[1], rom.getPath());
    }

    /** An action's value, either form. A path form is checked against filesDir (downloaded). */
    static RetroArchGame forAction(String value, File filesDir) {
        int colon = value == null ? -1 : value.indexOf(':');
        if (colon > 0 && value.startsWith("/", colon + 1)) return downloaded(value.substring(0, colon), value.substring(colon + 1), filesDir);
        return of(value);
    }

    String packageName() { return PACKAGE; }

    String activity() { return ACTIVITY; }

    /** The string extras the 32-bit RetroArch reads at start. */
    Map<String, String> extras() { return extras(PACKAGE); }

    /** The string extras that RetroArch build reads at start: its own cores and config. */
    Map<String, String> extras(String pkg) {
        if (!PACKAGES.contains(pkg)) throw new IllegalArgumentException("game: not a RetroArch build games start in");
        Map<String, String> x = new LinkedHashMap<>();
        x.put("ROM", romPath);
        x.put("LIBRETRO", "/data/user/0/" + pkg + "/cores/" + core + "_libretro_android.so");
        x.put("CONFIGFILE", "/storage/emulated/0/Android/data/" + pkg + "/files/retroarch.cfg");
        return x;
    }
}
