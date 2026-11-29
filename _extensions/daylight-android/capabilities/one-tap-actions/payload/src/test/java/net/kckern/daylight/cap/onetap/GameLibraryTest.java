package net.kckern.daylight.cap.onetap;

import static org.junit.Assert.*;

import org.junit.Test;

public class GameLibraryTest {
    static final String LIBRARY = "{\"systems\":{\"gb\":{\"label\":\"Game Boy\"},\"gba\":{\"label\":\"Game Boy Advance\"},"
            + "\"genesis\":{\"label\":\"Sega Genesis\"},\"n64\":{\"label\":\"Nintendo 64\"},\"gamegear\":{\"label\":\"Sega Game Gear\"}},"
            + "\"games\":["
            + "{\"id\":\"wario-land\",\"system\":\"gb\",\"title\":\"Wario Land\",\"romUrl\":\"https://evil.example/x\"},"
            + "{\"id\":\"pokemon-red\",\"system\":\"gb\",\"title\":\"Pokémon Red\"},"
            + "{\"id\":\"mario-kart-super-circuit\",\"system\":\"gba\",\"title\":\"Mario Kart Super Circuit\"},"
            + "{\"id\":\"sonic-the-hedgehog\",\"system\":\"genesis\",\"title\":\"Sonic the Hedgehog\"},"
            + "{\"id\":\"super-mario-64\",\"system\":\"n64\",\"title\":\"Super Mario 64\"},"
            + "{\"id\":\"sonic-gg\",\"system\":\"gamegear\",\"title\":\"Sonic\"},"
            + "{\"id\":\"../etc\",\"system\":\"gb\",\"title\":\"Bad\"},"
            + "{\"id\":\"pokemon-red\",\"system\":\"gb\",\"title\":\"Twice\"},"
            + "{\"id\":\"no-title\",\"system\":\"nes\"}"
            + "]}";

    @Test public void onlyTheSystemsRetroArchCanStartAreListedInSystemThenTitleOrder() {
        GameLibrary lib = GameLibrary.parse(LIBRARY);
        StringBuilder order = new StringBuilder();
        for (GameLibrary.Game g : lib.all()) order.append(g.system).append('/').append(g.gameId).append(' ');
        assertEquals("nes/no-title genesis/sonic-the-hedgehog gb/pokemon-red gb/wario-land gba/mario-kart-super-circuit ",
                order.toString());
        assertNull("no N64 core", lib.find("n64", "super-mario-64"));
        assertNull("no Game Gear core", lib.find("gamegear", "sonic-gg"));
        assertEquals("Pokémon Red", lib.find("gb", "pokemon-red").title);
        assertEquals("the id when there is no title", "no-title", lib.find("nes", "no-title").title);
        assertEquals("Game Boy", lib.find("gb", "pokemon-red").systemLabel);
        assertEquals("a system the answer does not name gets its own name", "NES", lib.find("nes", "no-title").systemLabel);
    }

    @Test public void eachSystemKeepsItsBoxShapeWithinSaneBoundsAndOneWhenUnsaid() {
        GameLibrary lib = GameLibrary.parse("{\"systems\":{\"snes\":{\"label\":\"Super Nintendo\",\"coverAspect\":1.42},"
                + "\"genesis\":{\"coverAspect\":0.635},\"nes\":{\"coverAspect\":9}},\"games\":["
                + "{\"id\":\"smk\",\"system\":\"snes\",\"title\":\"SMK\"},{\"id\":\"s\",\"system\":\"genesis\",\"title\":\"S\"},"
                + "{\"id\":\"bb\",\"system\":\"nes\",\"title\":\"BB\"},{\"id\":\"r\",\"system\":\"gb\",\"title\":\"R\"}]}");
        assertEquals(1.42, lib.find("snes", "smk").coverAspect, 1e-9);
        assertEquals(0.635, lib.find("genesis", "s").coverAspect, 1e-9);
        assertEquals("out of bounds is not trusted", 1.0, lib.find("nes", "bb").coverAspect, 1e-9);
        assertEquals("unsaid is square", 1.0, lib.find("gb", "r").coverAspect, 1e-9);
        assertEquals("kept between runs", 1.42, GameLibrary.parse(lib.toJson()).find("snes", "smk").coverAspect, 1e-9);
    }

    @Test public void theFilesAreAlwaysTheLibrarysOwnPathsBuiltFromTheIds() {
        GameLibrary.Game g = GameLibrary.parse(LIBRARY).find("gb", "wario-land");
        assertEquals("/api/v1/emulator/rom/gb/wario-land", g.romPath());
        assertEquals("/api/v1/emulator/art/gb/wario-land/cover", g.coverPath());
    }

    @Test public void theKeptFormReadsBackTheSame() {
        GameLibrary lib = GameLibrary.parse(LIBRARY);
        GameLibrary back = GameLibrary.parse(lib.toJson());
        assertEquals(lib.all().size(), back.all().size());
        assertEquals("Sega Genesis", back.find("genesis", "sonic-the-hedgehog").systemLabel);
        assertEquals(0, GameLibrary.parse("<html>").all().size());
        assertEquals(0, GameLibrary.parse(null).all().size());
    }
}
