package net.kckern.daylight.cap.onetap;

import static org.junit.Assert.*;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.Http;
import net.kckern.daylight.core.spi.ActionList;
import net.kckern.daylight.core.spi.LinkKeySource;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** The Games tab's payload half: the library, a download, its action, its pin, its removal. */
public class GameShelfTest {
    private static final String KEY = "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";
    private static final byte[] JPEG = { (byte) 0xff, (byte) 0xd8, (byte) 0xff, (byte) 0xe0, 0, 0x10, 'J', 'F', 'I', 'F', 0, 1 };
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private CoreRuntime core;
    private OneTapActionsCapability cap;
    private RecordingSink launcher;
    private File files;
    private volatile boolean homeDown;
    private volatile int romStatus = 200;
    private volatile boolean coverMissing;
    private final List<String> fetched = Collections.synchronizedList(new ArrayList<String>());
    private final List<String> asked = Collections.synchronizedList(new ArrayList<String>());

    private final Http http = new Http() {
        @Override public Reply get(String url) throws IOException {
            asked.add(url);
            if (homeDown) throw new IOException("no route to host");
            return new Reply(200, GameLibraryTest.LIBRARY);
        }
        @Override public Reply postJson(String url, String json) { throw new AssertionError("no POST"); }
        @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) { throw new AssertionError("no upload"); }
    };

    private final GameFetch fetch = (url, dest, limit, progress) -> {
        fetched.add(url);
        if (homeDown) throw new java.net.ConnectException("refused");
        boolean cover = url.endsWith("/cover");
        if (cover && coverMissing) throw new GameFetch.Refused(404);
        if (!cover && romStatus != 200) throw new GameFetch.Refused(romStatus);
        byte[] body = cover ? JPEG : new byte[] { 1, 2, 3, 4, 5, 6, 7, 8 };
        try (FileOutputStream out = new FileOutputStream(dest)) { out.write(body); }
        if (progress != null) progress.at(body.length, body.length);
        return new GameFetch.Fetched(body.length, cover ? "image/jpeg" : "application/octet-stream");
    };

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        launcher = new RecordingSink();
        files = tmp.newFolder("files");
        launcher.filesDir = files;
        cap = new OneTapActionsCapability(http, launcher, fetch);
        core.add(cap);
        core.prepare(new JSONObject());
        core.services().provide(LinkKeySource.class, () -> KEY);
        core.settings().set(Backend.BASE_URL, "https://home.example");
        core.settings().set("actions.1", "sonic|Sonic|game|game:genesis:Sonic the Hedgehog (JUE) [!].bin");
        cap.start();
    }

    @After public void tearDown() {
        cap.stop();
        TestCore.releaseMainThread();
    }

    private JSONObject games(JSONObject request) throws Exception {
        return new JSONObject(PayloadPort.named(GameShelf.PORT).call(request.toString(), 0));
    }

    private JSONObject list() throws Exception { return games(new JSONObject().put("op", "list")); }

    private JSONObject game(JSONObject list, String id) throws Exception {
        JSONArray g = list.getJSONArray("games");
        for (int i = 0; i < g.length(); i++) if (id.equals(g.getJSONObject(i).getString("id"))) return g.getJSONObject(i);
        return null;
    }

    /** Adds a game and waits for its download to finish. */
    private JSONObject add(String system, String gameId) throws Exception {
        JSONObject started = games(new JSONObject().put("op", "add").put("system", system).put("gameId", gameId));
        assertTrue(started.getBoolean("started"));
        long until = System.currentTimeMillis() + 5000;
        while (System.currentTimeMillis() < until) {
            JSONArray jobs = games(new JSONObject().put("op", "status")).getJSONArray("jobs");
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.getJSONObject(i);
                if (j.getString("id").equals(started.getString("id")) && ("done".equals(j.getString("state")) || "failed".equals(j.getString("state")))) return j;
            }
            Thread.sleep(10);
        }
        throw new AssertionError("the download never finished");
    }

    @Test public void theListIsTheLibraryOnTheSupportedSystemsEachAvailable() throws Exception {
        JSONObject l = list();
        assertEquals("[https://home.example/api/v1/emulator/library]", asked.toString());
        assertFalse(l.has("offline"));
        assertEquals(5, l.getJSONArray("games").length());
        JSONObject red = game(l, "g-gb-pokemon-red");
        assertEquals("available", red.getString("state"));
        assertEquals("Game Boy", red.getString("systemLabel"));
        assertEquals("https://home.example/api/v1/emulator/art/gb/pokemon-red/cover", red.getString("cover"));
        assertNull("no N64 game is listed", game(l, "g-n64-super-mario-64"));
        JSONObject sonic = l.getJSONArray("configured").getJSONObject(0);
        assertEquals("sonic", sonic.getString("id"));
        assertEquals("genesis", sonic.getString("system"));
        assertEquals("set-up", sonic.getString("state"));
    }

    @Test public void withHomeDownTheLastListIsShownAndSaysSo() throws Exception {
        list();
        homeDown = true;
        JSONObject l = list();
        assertEquals("No connection to home", l.getString("offline"));
        assertEquals(5, l.getJSONArray("games").length());
    }

    @Test public void addingDownloadsTheRomAndCoverAndTheGameBecomesALaunchableAction() throws Exception {
        list();
        JSONObject job = add("gb", "wario-land");
        assertEquals("done", job.getString("state"));
        assertEquals(8, job.getLong("bytes"));
        assertEquals(java.util.Arrays.asList("https://home.example/api/v1/emulator/rom/gb/wario-land",
                "https://home.example/api/v1/emulator/art/gb/wario-land/cover"), fetched);
        File rom = new File(files, "roms/gb/wario-land.gb");
        assertTrue(rom.isFile());
        assertTrue(new File(files, "boxart/g-gb-wario-land.jpg").isFile());
        assertFalse("no part file is left", new File(files, "roms/gb/wario-land.part").exists());

        JSONObject w = game(list(), "g-gb-wario-land");
        assertEquals("downloaded", w.getString("state"));
        assertEquals(new File(files, "boxart/g-gb-wario-land.jpg").getPath(), w.getString("art"));

        // It is an action now: listed for the widget, pinned through the setup's port, started in RetroArch.
        JSONArray actions = core.services().find(ActionList.class).actions();
        boolean listed = false;
        for (int i = 0; i < actions.length(); i++) listed |= "g-gb-wario-land".equals(actions.getJSONObject(i).getString("id"));
        assertTrue(listed);
        String requestId = "00000000-0000-0000-0000-000000000002";
        PayloadPort.named("phone-pin-action").call(new JSONObject().put("op", "pin").put("id", "g-gb-wario-land")
                .put("requestId", requestId).toString(), 0);
        assertTrue(launcher.pinnedIds.contains("pin-g-gb-wario-land"));
        assertEquals("home", game(list(), "g-gb-wario-land").getString("state"));
        games(new JSONObject().put("op", "play").put("id", "g-gb-wario-land"));
        assertEquals("[g-gb-wario-land " + rom.getPath() + "]", launcher.launched.toString());
        try {
            games(new JSONObject().put("op", "play").put("id", "lights"));
            fail("played something that is not a game");
        } catch (IllegalArgumentException expected) { }
    }

    @Test public void theDownloadedGamesSurviveARestart() throws Exception {
        list();
        add("gba", "mario-kart-super-circuit");
        cap.stop();
        OneTapActionsCapability again = new OneTapActionsCapability(http, launcher, fetch);
        CoreRuntime second = TestCore.create(core.shell().payloadDir());
        second.add(again);
        second.prepare(new JSONObject());
        second.settings().set(Backend.BASE_URL, "https://home.example");
        again.start();
        try {
            homeDown = true;
            JSONObject l = new JSONObject(PayloadPort.named(GameShelf.PORT).call("{\"op\":\"list\"}", 0));
            assertEquals("downloaded", game(l, "g-gba-mario-kart-super-circuit").getString("state"));
            assertNotNull(second.services().find(ActionList.class).describe("g-gba-mario-kart-super-circuit"));
        } finally {
            again.stop();
        }
    }

    @Test public void aMissingCoverLeavesTheGameWithoutOne() throws Exception {
        list();
        coverMissing = true;
        assertEquals("done", add("gb", "pokemon-red").getString("state"));
        assertFalse(game(list(), "g-gb-pokemon-red").has("art"));
    }

    @Test public void aRomHomeDoesNotHaveFailsInPlainWordsAndRecordsNothing() throws Exception {
        list();
        romStatus = 404;
        JSONObject job = add("gb", "pokemon-red");
        assertEquals("failed", job.getString("state"));
        assertEquals("Home does not have this game's file", job.getString("error"));
        assertEquals("available", game(list(), "g-gb-pokemon-red").getString("state"));
        assertFalse(new File(files, "roms/gb/pokemon-red.part").exists());
        homeDown = true;
        romStatus = 200;
        assertEquals("No connection to home", add("gb", "pokemon-red").getString("error"));
    }

    @Test public void onlyAGameInTheLibraryCanBeAdded() throws Exception {
        list();
        for (String[] bad : new String[][] { { "n64", "super-mario-64" }, { "gb", "../etc" }, { "gb", "not-there" } }) {
            try {
                games(new JSONObject().put("op", "add").put("system", bad[0]).put("gameId", bad[1]));
                fail("added " + bad[1]);
            } catch (IllegalArgumentException expected) { }
        }
        assertTrue(fetched.isEmpty());
    }

    @Test public void removingDeletesTheFilesForgetsTheGameAndDisablesItsShortcut() throws Exception {
        list();
        add("gb", "wario-land");
        launcher.pinnedIds.add("pin-g-gb-wario-land");
        games(new JSONObject().put("op", "remove").put("id", "g-gb-wario-land"));
        assertFalse(new File(files, "roms/gb/wario-land.gb").exists());
        assertFalse(new File(files, "boxart/g-gb-wario-land.jpg").exists());
        assertEquals("available", game(list(), "g-gb-wario-land").getString("state"));
        assertTrue(launcher.disabled.contains("pin-g-gb-wario-land"));
        assertNull(core.services().find(ActionList.class).describe("g-gb-wario-land"));
        try {
            games(new JSONObject().put("op", "remove").put("id", "sonic"));
            fail("removed a configured game");
        } catch (IllegalArgumentException expected) { }
    }

    @Test public void aZipRomKeepsItsZipExtension() throws Exception {
        File f = tmp.newFile("x");
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(new byte[] { 'P', 'K', 3, 4, 0 }); }
        assertTrue(GameShelf.isZip(f));
        assertEquals("jpg", GameShelf.imageExtension(writeTo(JPEG)));
        assertEquals("png", GameShelf.imageExtension(writeTo(new byte[] { (byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10 })));
        assertNull(GameShelf.imageExtension(writeTo("<html>".getBytes())));
    }

    private File writeTo(byte[] b) throws IOException {
        File f = tmp.newFile();
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(b); }
        return f;
    }
}
