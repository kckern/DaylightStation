package net.kckern.daylight.cap.onetap;

import static org.junit.Assert.*;

import org.junit.Test;

import java.io.File;

public class DownloadedGamesTest {
    private static DownloadedGames.Entry sml() {
        return new DownloadedGames.Entry("gb", "super-mario-land", "Super Mario Land", "roms/gb/super-mario-land.gb",
                "boxart/g-gb-super-mario-land.jpg", 65536, 1000);
    }

    @Test public void theIdIsTheSystemAndTheGameWhenItFitsAnActionId() {
        assertEquals("g-gb-super-mario-land", DownloadedGames.idFor("gb", "super-mario-land"));
        assertEquals("g-gba-mario-kart-super-circuit", DownloadedGames.idFor("gba", "mario-kart-super-circuit"));
        assertTrue(ActionCatalog.ID.matcher(DownloadedGames.idFor("gba", "mario-kart-super-circuit")).matches());
    }

    @Test public void aLongOrCapitalisedGameIdIsHashedToAStableActionId() {
        String longId = DownloadedGames.idFor("genesis", "sonic-the-hedgehog-2-special-edition");
        assertTrue(longId, longId.matches("g-genesis-[0-9a-f]{10}"));
        assertEquals(longId, DownloadedGames.idFor("genesis", "sonic-the-hedgehog-2-special-edition"));
        String caps = DownloadedGames.idFor("nes", "Zelda_II");
        assertTrue(caps, caps.matches("g-nes-[0-9a-f]{10}"));
        assertNotEquals(caps, DownloadedGames.idFor("nes", "zelda_ii"));
        assertTrue(ActionCatalog.ID.matcher(longId).matches());
    }

    @Test public void theLabelIsThePlainTitleAtMostTwentyFiveCharacters() {
        assertEquals("Pokémon Red", DownloadedGames.labelFor("Pokémon Red", "pokemon-red"));
        assertEquals("Super Mario Land 2", DownloadedGames.labelFor("  Super\tMario  Land 2 ", "x"));
        assertEquals("Mario Kart Super Circuit", DownloadedGames.labelFor("Mario Kart Super Circuit", "x"));
        String cut = DownloadedGames.labelFor("The Legend of Zelda: A Link to the Past", "x");
        assertEquals("The Legend of Zelda: A", cut);
        assertTrue(cut.length() <= 25);
        assertEquals("Abcdefghijklmnopqrstuvwxy", DownloadedGames.labelFor("Abcdefghijklmnopqrstuvwxyz0123", "x"));
        assertEquals("the id when the title is empty", "wario-land", DownloadedGames.labelFor("\u0007 ", "wario-land"));
    }

    @Test public void theRomFileIsNamedByTheSystem() {
        assertEquals("roms/gb/a.gb", DownloadedGames.romFile("gb", "a", false));
        assertEquals("roms/gbc/a.gbc", DownloadedGames.romFile("gbc", "a", false));
        assertEquals("roms/nes/a.nes", DownloadedGames.romFile("nes", "a", false));
        assertEquals("roms/snes/a.sfc", DownloadedGames.romFile("snes", "a", false));
        assertEquals("roms/genesis/a.bin", DownloadedGames.romFile("genesis", "a", false));
        assertEquals("roms/gba/a.gba", DownloadedGames.romFile("gba", "a", false));
        assertEquals("roms/gba/a.zip", DownloadedGames.romFile("gba", "a", true));
    }

    @Test public void theStoreRoundTrips() {
        DownloadedGames d = new DownloadedGames();
        assertTrue(d.put(sml()));
        assertTrue(d.put(new DownloadedGames.Entry("gba", "mario-kart-super-circuit", "Mario Kart Super Circuit",
                "roms/gba/mario-kart-super-circuit.zip", "", 4_000_000, 2000)));
        DownloadedGames back = DownloadedGames.fromJson(d.toJson());
        assertEquals(2, back.all().size());
        DownloadedGames.Entry e = back.find("g-gb-super-mario-land");
        assertEquals("gb", e.system);
        assertEquals("super-mario-land", e.gameId);
        assertEquals("Super Mario Land", e.label);
        assertEquals("roms/gb/super-mario-land.gb", e.romFile);
        assertEquals("boxart/g-gb-super-mario-land.jpg", e.artFile);
        assertEquals(65536, e.bytes);
        assertEquals("", back.find("g-gba-mario-kart-super-circuit").artFile);
        assertNotNull(back.remove("g-gb-super-mario-land"));
        assertNull(back.find("g-gb-super-mario-land"));
    }

    @Test public void downloadingAgainReplacesTheEntry() {
        DownloadedGames d = new DownloadedGames();
        d.put(sml());
        d.put(new DownloadedGames.Entry("gb", "super-mario-land", "Super Mario Land", "roms/gb/super-mario-land.zip", "", 7, 3000));
        assertEquals(1, d.all().size());
        assertEquals("roms/gb/super-mario-land.zip", d.find("g-gb-super-mario-land").romFile);
    }

    @Test public void anEntryThisClassCouldNotHaveWrittenIsLeftOut() {
        String json = "{\"games\":["
                + "{\"system\":\"gb\",\"gameId\":\"ok\",\"label\":\"Ok\",\"rom\":\"roms/gb/ok.gb\",\"art\":\"\"},"
                + "{\"system\":\"gb\",\"gameId\":\"x\",\"label\":\"X\",\"rom\":\"roms/gb/../../../etc/x.gb\",\"art\":\"\"},"
                + "{\"system\":\"gb\",\"gameId\":\"y\",\"label\":\"Y\",\"rom\":\"roms/gb/z.gb\",\"art\":\"\"},"
                + "{\"system\":\"gb\",\"gameId\":\"w\",\"label\":\"W\",\"rom\":\"/sdcard/w.gb\",\"art\":\"\"},"
                + "{\"system\":\"psx\",\"gameId\":\"p\",\"label\":\"P\",\"rom\":\"roms/psx/p.bin\",\"art\":\"\"},"
                + "{\"system\":\"gb\",\"gameId\":\"a\",\"label\":\"A\",\"rom\":\"roms/gb/a.gb\",\"art\":\"boxart/g-gb-other.jpg\"},"
                + "{\"system\":\"gb\",\"gameId\":\"b\",\"label\":\"\\u0000B\",\"rom\":\"roms/gb/b.gb\",\"art\":\"\"},"
                + "{\"system\":\"gb\",\"gameId\":\"c\",\"label\":\"An overly long label beyond 25\",\"rom\":\"roms/gb/c.gb\",\"art\":\"\"}"
                + "]}";
        DownloadedGames d = DownloadedGames.fromJson(json);
        assertEquals(1, d.all().size());
        assertEquals("g-gb-ok", d.all().get(0).id);
        assertEquals(0, DownloadedGames.fromJson("not json").all().size());
        assertEquals(0, DownloadedGames.fromJson(null).all().size());
    }

    @Test public void theActionValueIsTheRomsWholePathUnderTheFilesFolder() {
        File files = new File("/storage/emulated/0/Android/data/net.kckern.daylight.gametab/files");
        assertEquals("gb:/storage/emulated/0/Android/data/net.kckern.daylight.gametab/files/roms/gb/super-mario-land.gb",
                DownloadedGames.actionValue(sml(), files));
    }
}
