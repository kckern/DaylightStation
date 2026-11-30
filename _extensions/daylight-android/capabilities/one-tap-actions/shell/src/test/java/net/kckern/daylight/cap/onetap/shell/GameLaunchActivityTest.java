package net.kckern.daylight.cap.onetap.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class GameLaunchActivityTest {
    @Test public void onlyTheGameStartedLastIsBroughtBackRatherThanRestarted() {
        String sml = "/storage/emulated/0/Android/data/p/files/roms/gb/super-mario-land.gb";
        assertTrue(GameLaunchActivity.sameGame(sml, sml));
        assertFalse(GameLaunchActivity.sameGame(null, sml));
        assertFalse(GameLaunchActivity.sameGame(sml, "/storage/emulated/0/Games/Genesis/s.bin"));
        assertFalse(GameLaunchActivity.sameGame("", ""));
    }

    @Test public void onlyRetroArchsOwnExtrasArePassedOn() {
        assertArrayEquals(new String[] { "ROM", "LIBRETRO", "CONFIGFILE" }, GameLaunchActivity.EXTRAS);
        assertEquals("com.retroarch.ra32", GameLaunchActivity.RETROARCH);
    }

    @Test public void theBuildIsTheOneTheCorePathBelongsTo() {
        assertEquals("com.retroarch.aarch64", GameLaunchActivity.retroArchFor("/data/user/0/com.retroarch.aarch64/cores/snes9x_libretro_android.so"));
        assertEquals("com.retroarch.ra32", GameLaunchActivity.retroArchFor("/data/user/0/com.retroarch.ra32/cores/snes9x_libretro_android.so"));
        assertEquals("com.retroarch.ra32", GameLaunchActivity.retroArchFor("/data/user/0/com.evil/cores/x.so"));
        assertEquals("com.retroarch.ra32", GameLaunchActivity.retroArchFor(null));
    }

    @Test public void aPackedCoreIsFoundByTheCoresFileName() {
        assertEquals("libsnes9x_libretro_android.so", GameLaunchActivity.packedName("/data/user/0/com.retroarch.aarch64/cores/snes9x_libretro_android.so"));
        assertEquals("libgenesis_plus_gx_libretro_android.so", GameLaunchActivity.packedName("/x/genesis_plus_gx_libretro_android.so"));
        assertNull(GameLaunchActivity.packedName("/x/../evil.so"));
        assertNull(GameLaunchActivity.packedName("/x/Snes9x_libretro_android.so"));
        assertNull(GameLaunchActivity.packedName(null));
    }

    @Test public void aShortcutForOneBuildStartsTheOtherWithItsFolders() {
        assertArrayEquals(new String[] { "com.retroarch.aarch64", "com.retroarch.ra32" }, GameLaunchActivity.preferring("com.retroarch.aarch64"));
        assertArrayEquals(new String[] { "com.retroarch.ra32", "com.retroarch.aarch64" }, GameLaunchActivity.preferring("com.retroarch.ra32"));
        assertEquals("/data/user/0/com.retroarch.aarch64/cores/snes9x_libretro_android.so",
                GameLaunchActivity.moved("/data/user/0/com.retroarch.ra32/cores/snes9x_libretro_android.so", "com.retroarch.ra32", "com.retroarch.aarch64"));
        assertEquals("/storage/emulated/0/Android/data/com.retroarch.aarch64/files/retroarch.cfg",
                GameLaunchActivity.moved("/storage/emulated/0/Android/data/com.retroarch.ra32/files/retroarch.cfg", "com.retroarch.ra32", "com.retroarch.aarch64"));
        assertEquals("/x/y", GameLaunchActivity.moved("/x/y", "com.retroarch.ra32", "com.retroarch.ra32"));
    }

    @Test public void retroArchQuitsOnLeavingWhereItCannotBeEnded() {
        assertFalse(GameLaunchActivity.quitsOnLeaving(29));   // the game tablet, Android 10
        assertFalse(GameLaunchActivity.quitsOnLeaving(33));
        assertTrue(GameLaunchActivity.quitsOnLeaving(34));    // Android 14: killBackgroundProcesses refuses
        assertTrue(GameLaunchActivity.quitsOnLeaving(37));
        assertEquals("QUITFOCUS", GameLaunchActivity.QUITFOCUS);
    }
}
