package net.kckern.daylight.cap.onetap;

import static org.junit.Assert.*;

import net.kckern.daylight.cap.onetap.ActionCatalog.Action;
import net.kckern.daylight.cap.onetap.ActionCatalog.Kind;

import org.junit.Rule;
import org.junit.Test;

import java.util.Arrays;
import java.util.Map;

public class RetroArchGameTest {
    @Test public void aGameLineIsAGameAction() {
        ActionCatalog c = ActionCatalog.parse(Arrays.asList(
                "sonic|Sonic|play|game:genesis:Sonic the Hedgehog (JUE) [!].bin"));
        Action sonic = c.find("sonic");
        assertEquals(Kind.GAME, sonic.kind);
        assertNull("RetroArch is started by this capability, not through a link", sonic.linkKind());
    }

    @Test public void theLaunchNamesTheRomTheCoreAndTheConfig() {
        RetroArchGame g = RetroArchGame.of("genesis:Sonic the Hedgehog (JUE) [!].bin");
        assertEquals("com.retroarch.ra32", g.packageName());
        assertEquals("com.retroarch.browser.retroactivity.RetroActivityFuture", g.activity());
        Map<String, String> x = g.extras();
        assertEquals("/storage/emulated/0/Games/Genesis/Sonic the Hedgehog (JUE) [!].bin", x.get("ROM"));
        assertEquals("/data/user/0/com.retroarch.ra32/cores/genesis_plus_gx_libretro_android.so", x.get("LIBRETRO"));
        assertEquals("/storage/emulated/0/Android/data/com.retroarch.ra32/files/retroarch.cfg", x.get("CONFIGFILE"));
    }

    @Test public void eachSystemHasItsFolderAndCore() {
        assertEquals("/storage/emulated/0/Games/GB/a.gbc", RetroArchGame.of("gbc:a.gbc").extras().get("ROM"));
        assertTrue(RetroArchGame.of("gbc:a.gbc").extras().get("LIBRETRO").endsWith("/gambatte_libretro_android.so"));
        assertTrue(RetroArchGame.of("snes:a.sfc").extras().get("LIBRETRO").endsWith("/snes9x_libretro_android.so"));
        assertTrue(RetroArchGame.of("nes:a.nes").extras().get("LIBRETRO").endsWith("/fceumm_libretro_android.so"));
        assertTrue(RetroArchGame.of("gba:a.gba").extras().get("LIBRETRO").endsWith("/mgba_libretro_android.so"));
    }

    @Test public void refusesAnUnknownSystemOrAPathInTheRomName() {
        for (String bad : new String[] { "psx:a.bin", "genesis:", "genesis:../x.bin", "genesis:a/b.bin", "genesis:..", "nosystem" }) {
            try {
                RetroArchGame.of(bad);
                fail("accepted " + bad);
            } catch (IllegalArgumentException expected) {
                assertFalse("the message does not repeat the file name", expected.getMessage().contains("x.bin"));
            }
        }
    }

    @Rule public org.junit.rules.TemporaryFolder tmp = new org.junit.rules.TemporaryFolder();

    @Test public void aDownloadedRomStartsFromItsWholePathWithItsSystemsCore() throws Exception {
        java.io.File files = tmp.newFolder("files");
        String rom = new java.io.File(files, "roms/gb/super-mario-land.gb").getPath();
        RetroArchGame g = RetroArchGame.forAction("gb:" + rom, files);
        Map<String, String> x = g.extras();
        assertEquals(rom, x.get("ROM"));
        assertEquals("/data/user/0/com.retroarch.ra32/cores/gambatte_libretro_android.so", x.get("LIBRETRO"));
        assertEquals("/storage/emulated/0/Android/data/com.retroarch.ra32/files/retroarch.cfg", x.get("CONFIGFILE"));
        assertTrue(RetroArchGame.forAction("nes:" + files + "/roms/nes/smb.nes", files).extras().get("LIBRETRO").endsWith("/fceumm_libretro_android.so"));
        assertEquals("the /sdcard/Games form still works", "/storage/emulated/0/Games/Genesis/s.bin",
                RetroArchGame.forAction("genesis:s.bin", files).extras().get("ROM"));
    }

    @Test public void aDownloadedRomOutsideThisAppsRomsFolderIsRefused() throws Exception {
        java.io.File files = tmp.newFolder("files");
        java.io.File other = tmp.newFolder("other");
        String[] bad = {
                "gb:" + files + "/roms/../secret.gb",
                "gb:" + files + "/roms/gb/../../../other/x.gb",
                "gb:" + other + "/roms/gb/x.gb",
                "gb:" + files + "/boxart/x.gb",
                "gb:" + files + "/roms",
                "psx:" + files + "/roms/psx/x.bin",
                "gb:/storage/emulated/0/Games/GB/x.gb",
        };
        for (String value : bad) {
            try {
                RetroArchGame.forAction(value, files);
                fail("accepted " + value);
            } catch (IllegalArgumentException expected) {
                assertFalse("the message does not repeat the path", expected.getMessage().contains(files.getPath()));
            }
        }
        try {
            RetroArchGame.forAction("gb:" + files + "/roms/gb/x.gb", null);
            fail("accepted a path with no files folder");
        } catch (IllegalArgumentException expected) { }
    }

    @Test public void aSettingsLineCannotNameAPath() {
        try {
            ActionCatalog.parse(Arrays.asList("x|X|game|game:gb:/storage/emulated/0/Android/data/p/files/roms/gb/x.gb"));
            fail("a settings line named a path");
        } catch (IllegalArgumentException expected) { }
    }

    @Test public void onlyTheSystemsWithACoreAreSupported() {
        assertEquals(Arrays.asList("nes", "snes", "genesis", "gb", "gbc", "gba"), RetroArchGame.SUPPORTED);
        assertFalse(RetroArchGame.supported("n64"));
        assertFalse(RetroArchGame.supported("gamegear"));
        assertFalse(RetroArchGame.supported(null));
    }

    @Test public void the64BitBuildGetsItsOwnCoresAndConfig() {
        java.util.Map<String, String> x = RetroArchGame.of("snes:a.sfc").extras("com.retroarch.aarch64");
        assertEquals("/storage/emulated/0/Games/SNES/a.sfc", x.get("ROM"));
        assertEquals("/data/user/0/com.retroarch.aarch64/cores/snes9x_libretro_android.so", x.get("LIBRETRO"));
        assertEquals("/storage/emulated/0/Android/data/com.retroarch.aarch64/files/retroarch.cfg", x.get("CONFIGFILE"));
        assertEquals(RetroArchGame.of("snes:a.sfc").extras(), RetroArchGame.of("snes:a.sfc").extras("com.retroarch.ra32"));
        assertThrows(IllegalArgumentException.class, () -> RetroArchGame.of("snes:a.sfc").extras("com.other"));
    }
}
