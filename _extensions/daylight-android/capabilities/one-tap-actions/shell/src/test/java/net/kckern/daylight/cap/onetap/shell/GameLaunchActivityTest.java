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
}
