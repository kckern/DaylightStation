package net.kckern.daylight.cap.onetap;

import static org.junit.Assert.*;

import net.kckern.daylight.core.backend.Http;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Home's bezels, shaders and overrides copied into the device's folder, one source for every handheld. */
public class PresentationSyncTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static final String CFG = "config/Genesis Plus GX/Genesis Plus GX.cfg";
    private final Map<String, byte[]> home = new HashMap<>();
    private final List<String> fetched = new ArrayList<>();
    private JSONObject viewports = new JSONObject();

    private String sha(byte[] b) throws Exception {
        File f = tmp.newFile();
        Files.write(f.toPath(), b);
        return GameShelf.sha256(f);
    }

    private String answer() throws Exception {
        JSONArray files = new JSONArray();
        for (Map.Entry<String, byte[]> e : home.entrySet()) {
            files.put(new JSONObject().put("path", e.getKey()).put("bytes", e.getValue().length).put("sha256", sha(e.getValue()))
                    .put("url", "/api/v1/emulator/handheld/presentation/retroarch/file?path=" + URLEncoder.encode(e.getKey(), "UTF-8").replace("+", "%20")));
        }
        return new JSONObject().put("files", files).put("viewports", viewports).toString();
    }

    private final PresentationSync.Io io = new PresentationSync.Io() {
        @Override public String url(String path) { return "https://home.example" + path; }
        @Override public Http http() {
            return new Http() {
                @Override public Reply get(String url) throws IOException {
                    try { return new Reply(200, answer()); } catch (Exception e) { throw new IOException(e); }
                }
                @Override public Reply postJson(String url, String json) { throw new AssertionError(); }
                @Override public Reply postFile(String url, String type, File file, Map<String, String> headers) { throw new AssertionError(); }
            };
        }
        @Override public GameFetch fetch() {
            return (url, dest, limit, progress) -> {
                fetched.add(url);
                String path = java.net.URLDecoder.decode(url.substring(url.indexOf("path=") + 5), "UTF-8");
                byte[] body = home.get(path);
                try (FileOutputStream out = new FileOutputStream(dest)) { out.write(body); }
                return new GameFetch.Fetched(body.length, "");
            };
        }
        @Override public void note(String message) { }
    };

    @Test public void copiesEveryFileFillsInTheRootAndTheCoresViewportAndSkipsWhatDidNotChange() throws Exception {
        home.put(CFG, "input_overlay = \"{root}/overlays/borders/genesis/x.cfg\"\ncustom_viewport_x = \"5\"\n".getBytes(StandardCharsets.UTF_8));
        home.put("overlays/borders/genesis/border.png", new byte[] { (byte) 0x89, 'P', 'N', 'G', '{', 'r' });
        viewports.put("Genesis Plus GX", new JSONObject().put("custom_viewport_x", 0).put("custom_viewport_y", -12)
                .put("custom_viewport_width", 1466).put("custom_viewport_height", 902));
        File root = tmp.newFolder("retroarch");

        assertEquals(2, PresentationSync.sync(io, "/api/v1/emulator/handheld/presentation/retroarch", 2340, 1080, root));
        String cfg = new String(Files.readAllBytes(new File(root, CFG).toPath()), StandardCharsets.UTF_8);
        assertTrue(cfg, cfg.contains("input_overlay = \"" + root.getCanonicalPath() + "/overlays/borders/genesis/x.cfg\""));
        assertFalse("home's own viewport line is replaced", cfg.contains("custom_viewport_x = \"5\""));
        assertTrue(cfg, cfg.endsWith("custom_viewport_x = \"0\"\ncustom_viewport_y = \"-12\"\ncustom_viewport_width = \"1466\"\ncustom_viewport_height = \"902\"\n"));
        assertArrayEquals("a binary file is copied as it is", home.get("overlays/borders/genesis/border.png"),
                Files.readAllBytes(new File(root, "overlays/borders/genesis/border.png").toPath()));

        fetched.clear();
        assertEquals(0, PresentationSync.sync(io, "/api/v1/emulator/handheld/presentation/retroarch", 2340, 1080, root));
        assertTrue("nothing fetched again", fetched.isEmpty());

        // Another screen: only the override whose viewport moved comes again.
        viewports.getJSONObject("Genesis Plus GX").put("custom_viewport_width", 1200);
        assertEquals(1, PresentationSync.sync(io, "/api/v1/emulator/handheld/presentation/retroarch", 1920, 1200, root));
        assertEquals(1, fetched.size());

        // Home stops listing a file: it goes.
        home.remove("overlays/borders/genesis/border.png");
        PresentationSync.sync(io, "/api/v1/emulator/handheld/presentation/retroarch", 1920, 1200, root);
        assertFalse(new File(root, "overlays/borders/genesis/border.png").exists());
    }

    @Test public void aCopyCutShortResumesWithoutFetchingWhatLandedAgain() throws Exception {
        home.put("a.png", new byte[] { 1 });
        home.put("b.png", new byte[] { 2 });
        home.put("c.png", new byte[] { 3 });
        File root = tmp.newFolder("retroarch2");
        PresentationSync.Io dying = new PresentationSync.Io() {
            int n;
            @Override public String url(String path) { return io.url(path); }
            @Override public Http http() { return io.http(); }
            @Override public GameFetch fetch() {
                return (url, dest, limit, progress) -> {
                    if (++n == 2) throw new java.io.InterruptedIOException("app closed");
                    return io.fetch().to(url, dest, limit, progress);
                };
            }
            @Override public void note(String message) { }
        };
        try {
            PresentationSync.sync(dying, "/api/v1/emulator/handheld/presentation/retroarch", 2340, 1080, root);
            fail("expected the interruption");
        } catch (java.io.InterruptedIOException expected) { /* cut short */ }
        fetched.clear();
        assertEquals(2, PresentationSync.sync(io, "/api/v1/emulator/handheld/presentation/retroarch", 2340, 1080, root));
        assertEquals("only the two that had not landed", 2, fetched.size());
    }

    @Test public void refusesPathsThatLeaveTheFolder() throws Exception {
        assertEquals(CFG, PresentationSync.safePath(CFG));
        for (String bad : new String[] { "../x", "a/../b", "/abs", "a//b", ".hidden", "", "a\\b" }) {
            assertNull(bad, PresentationSync.safePath(bad));
        }
        assertEquals("Snes9x", PresentationSync.coreOf("config/Snes9x/Snes9x.cfg"));
        assertNull(PresentationSync.coreOf("config/Snes9x/Snes9x.glslp"));
        assertNull(PresentationSync.coreOf("config/Snes9x/Other.cfg"));
        assertEquals("", PresentationSync.viewportLines(new JSONObject().put("custom_viewport_x", 1)));
    }
}
