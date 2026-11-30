package net.kckern.daylight.cap.onetap.shell;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.widget.Toast;

/**
 * Where a game's shortcut lands (one-tap-actions, AndroidSurfaces): no window, gone at once.
 * It starts RetroArch on the game the shortcut names.
 *
 * RetroArch runs one game per process and cannot swap it in place: a start with
 * CLEAR_TASK while another game is open leaves the old activity undestroyed and the new
 * one on RetroArch's splash for good (seen on the game tablet, Android 10). So another
 * game's RetroArch, in the background behind this tap, is ended first
 * (killBackgroundProcesses, which reaches only a process that is not in front); battery
 * saves are flushed by RetroArch every autosave_interval (10 s on the tablet), so at most
 * that is lost. The game this activity started last is only brought back to the front,
 * where it was left.
 *
 * Not exported: only this app, and the shortcuts it pinned (which the launcher starts as
 * this app), reach it. Only the three extras RetroArch reads are passed on, to RetroArch's
 * game activity alone. The RetroArch is the build whose folder the LIBRETRO extra names
 * (com.retroarch.ra32 or com.retroarch.aarch64) when that one is installed; else the other,
 * with the core and config paths moved to its folders, so a shortcut made for one build
 * still starts the game where only the other is installed.
 *
 * A game switch: up to Android 13 another game's RetroArch is ended first; from Android 14,
 * where an app may not end another's process, RetroArch is started with QUITFOCUS so it
 * quits when it leaves the screen and every start finds it closed.
 *
 * Two things the device holds itself win over RetroArch's own, so nothing has to be set up
 * inside RetroArch: a core packed into this APK (the device file's gameCores, unpacked in this
 * app's library folder as lib<core>_libretro_android.so) is passed as LIBRETRO, and the config
 * the Games tab writes from home's handheld setup (retroarch.cfg in the games folder, where
 * games.runnerConfig is on) as CONFIGFILE. Both are looked up at each start, so a shortcut
 * pinned before an update still finds them.
 */
public final class GameLaunchActivity extends Activity {
    static final String RETROARCH = "com.retroarch.ra32";
    static final String[] RETROARCHES = { RETROARCH, "com.retroarch.aarch64" };
    static final String GAME_ACTIVITY = "com.retroarch.browser.retroactivity.RetroActivityFuture";
    static final String[] EXTRAS = { "ROM", "LIBRETRO", "CONFIGFILE" };
    private static final String PREFS = "daylight.games";
    private static final String LAST = "lastRom";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        boolean waiting = false;
        try {
            waiting = launch(getIntent());
        } catch (RuntimeException notStarted) {
            notStarted(notStarted);
        }
        if (!waiting) done();
    }

    private void done() {
        finish();
        overridePendingTransition(0, 0);
    }

    private void notStarted(RuntimeException e) {
        android.util.Log.w("DaylightGame", "game not started", e);
        Toast.makeText(this, "Could not start the game: RetroArch did not open", Toast.LENGTH_LONG).show();
    }

    /** Always false now: the start is immediate (the activity finishes at once). */
    private boolean launch(Intent from) {
        String rom = from == null ? null : from.getStringExtra("ROM");
        if (rom == null || rom.isEmpty()) return false;
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        boolean sameGame = sameGame(prefs.getString(LAST, null), rom);
        String named = retroArchFor(from.getStringExtra("LIBRETRO"));
        String retroArch = null;
        for (String pkg : preferring(named)) {
            if (installed(pkg)) { retroArch = pkg; break; }
        }
        if (retroArch == null) {
            Toast.makeText(this, "RetroArch is not installed", Toast.LENGTH_LONG).show();
            return false;
        }
        Intent game = new Intent(Intent.ACTION_MAIN).setClassName(retroArch, GAME_ACTIVITY);
        for (String key : EXTRAS) {
            String v = from.getStringExtra(key);
            if (v != null) game.putExtra(key, "ROM".equals(key) ? v : moved(v, named, retroArch));
        }
        String packed = packedCore(from.getStringExtra("LIBRETRO"));
        if (packed != null) game.putExtra("LIBRETRO", packed);
        java.io.File config = new java.io.File(gamesFolder(), CONFIG_FILE);
        if (config.isFile()) game.putExtra("CONFIGFILE", config.getPath());
        if (quitsOnLeaving(android.os.Build.VERSION.SDK_INT)) {
            // From Android 14 no app may end another app's process, and a game started into a
            // running RetroArch leaves it stuck or crashes it. So RetroArch is told to quit as
            // soon as it leaves the screen (QUITFOCUS, as external launchers do): every start
            // finds it closed, and a switch is a plain start. Leaving a game ends it; the battery
            // save is written every autosave_interval (home's config: 10 s).
            game.putExtra(QUITFOCUS, "true");   // a string, as RetroArch reads it
            game.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        } else if (sameGame) {
            // Back to where it was left; a RetroArch no longer running starts it again from the extras.
            game.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        } else {
            // Up to Android 13: another game's RetroArch in the background is ended first.
            ActivityManager am = getSystemService(ActivityManager.class);
            try {
                if (am != null) am.killBackgroundProcesses(retroArch);
            } catch (RuntimeException refused) {
                android.util.Log.w("DaylightGame", "RetroArch in the background not ended", refused);
            }
            game.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        }
        android.util.Log.i("DaylightGame", "starting " + new java.io.File(rom).getName());
        startActivity(game);
        prefs.edit().putString(LAST, rom).apply();
        return false;
    }

    /** RetroArch's extra that makes it quit when it loses the screen. */
    static final String QUITFOCUS = "QUITFOCUS";

    /** Whether RetroArch must quit on leaving: where this app can no longer end it (Android 14+). Pure. */
    static boolean quitsOnLeaving(int sdk) { return sdk >= 34; }

    /**
     * Whether that build is installed. The package manager, not resolveActivity: on a Samsung
     * phone resolveActivity answered for ra32 while it was not installed, and the start failed.
     */
    private boolean installed(String pkg) {
        try {
            getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (android.content.pm.PackageManager.NameNotFoundException absent) {
            return false;
        }
    }

    static final String CONFIG_FILE = "retroarch.cfg";

    /** The core's file in this app's library folder when the APK packs it; null when it does not. */
    private String packedCore(String libretro) {
        String name = packedName(libretro);
        String dir = getApplicationInfo().nativeLibraryDir;
        if (name == null || dir == null) return null;
        java.io.File f = new java.io.File(dir, name);
        return f.isFile() ? f.getPath() : null;
    }

    /**
     * The games folder (the payload's AndroidSurfaces.gameFilesDir): Download/Daylight from
     * Android 11, where RetroArch can read it; this app's external files folder before.
     */
    private java.io.File gamesFolder() {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            return new java.io.File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS), "Daylight");
        }
        return getExternalFilesDir(null);
    }

    /** lib<core>_libretro_android.so for a core path (any folder); null for anything else. Pure. */
    static String packedName(String libretro) {
        if (libretro == null) return null;
        String base = libretro.substring(libretro.lastIndexOf('/') + 1);
        return base.matches("[a-z0-9_]{1,40}_libretro_android\\.so") ? "lib" + base : null;
    }

    /** The builds in the order to try: the one named first. Pure. */
    static String[] preferring(String named) {
        String[] order = new String[RETROARCHES.length];
        order[0] = named;
        int i = 1;
        for (String pkg : RETROARCHES) if (!pkg.equals(named)) order[i++] = pkg;
        return order;
    }

    /** A core or config path of one build's folders, in the other's. Pure. */
    static String moved(String path, String from, String to) {
        if (path == null || from.equals(to)) return path;
        return path.replace("/" + from + "/", "/" + to + "/");
    }

    /** The RetroArch build whose private folder the core path is in; ra32 for any other. Pure. */
    static String retroArchFor(String libretro) {
        for (String pkg : RETROARCHES) {
            if (libretro != null && libretro.startsWith("/data/user/0/" + pkg + "/")) return pkg;
        }
        return RETROARCH;
    }

    /** Whether the game asked for is the one this activity started last. Pure. */
    static boolean sameGame(String last, String rom) {
        return last != null && rom != null && !rom.isEmpty() && last.equals(rom);
    }
}
