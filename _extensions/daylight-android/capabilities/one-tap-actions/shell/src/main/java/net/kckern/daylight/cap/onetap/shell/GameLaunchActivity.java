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
 * (com.retroarch.ra32 or com.retroarch.aarch64), so a shortcut starts the build its core
 * path was made for; a shortcut with neither starts ra32.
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
        try {
            launch(getIntent());
        } catch (RuntimeException notStarted) {
            Toast.makeText(this, "Could not start the game: RetroArch did not open", Toast.LENGTH_LONG).show();
        }
        finish();
        overridePendingTransition(0, 0);
    }

    private void launch(Intent from) {
        String rom = from == null ? null : from.getStringExtra("ROM");
        if (rom == null || rom.isEmpty()) return;
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        boolean sameGame = sameGame(prefs.getString(LAST, null), rom);
        String retroArch = retroArchFor(from.getStringExtra("LIBRETRO"));
        Intent game = new Intent(Intent.ACTION_MAIN).setClassName(retroArch, GAME_ACTIVITY);
        for (String key : EXTRAS) {
            String v = from.getStringExtra(key);
            if (v != null) game.putExtra(key, v);
        }
        if (game.resolveActivity(getPackageManager()) == null) {
            Toast.makeText(this, "RetroArch (" + retroArch + ") is not installed", Toast.LENGTH_LONG).show();
            return;
        }
        if (sameGame) {
            // Back to where it was left; a RetroArch no longer running starts it again from the extras.
            game.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        } else {
            ActivityManager am = getSystemService(ActivityManager.class);
            if (am != null) am.killBackgroundProcesses(retroArch);
            game.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        }
        startActivity(game);
        prefs.edit().putString(LAST, rom).apply();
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
