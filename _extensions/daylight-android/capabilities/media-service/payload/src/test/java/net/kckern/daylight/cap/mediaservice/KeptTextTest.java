package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;

/** The text kept with a kept track (readalong B16, plan P14): written whole, read by id, gone only with its audio. */
public class KeptTextTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static final String TALK = "talk:ldsgc/ldsgc202510/12";

    private static JSONObject text(String rev) throws Exception {
        return new JSONObject().put("id", TALK).put("kind", "talk").put("rev", rev)
                .put("blocks", new JSONArray().put(new JSONObject().put("t", "para").put("chars", 3)));
    }

    @Test public void whatIsWrittenIsReadBackInTheFormatTrackTextReads() throws Exception {
        KeptText k = new KeptText(new File(tmp.getRoot(), "kept/text"));
        k.write(TALK, text("r1"), "\"e1\"", 42);
        JSONObject read = k.read(TALK);
        assertEquals(TALK, read.getString("id"));
        assertEquals("\"e1\"", read.getString("etag"));
        assertEquals("r1", read.getJSONObject("text").getString("rev"));
        assertEquals(42, read.getLong("savedAt"));
        assertEquals(KeptCollections.fileName(TALK), k.fileFor(TALK).getName());
        assertFalse("nothing left beside it", new File(k.fileFor(TALK).getParentFile(), k.fileFor(TALK).getName() + ".tmp").exists());
        assertTrue(k.bytes(TALK) > 0);
        assertEquals(k.fileFor(TALK).length(), k.bytes(TALK));
    }

    @Test public void aNewerTextReplacesTheOldOne() throws Exception {
        KeptText k = new KeptText(tmp.getRoot());
        k.write(TALK, text("r1"), "\"e1\"", 1);
        k.write(TALK, text("r2"), "\"e2\"", 2);
        assertEquals("r2", k.read(TALK).getJSONObject("text").getString("rev"));
        assertEquals("\"e2\"", k.read(TALK).getString("etag"));
    }

    @Test public void aFileNamingAnotherIdIsNotThisTracksText() throws Exception {
        KeptText k = new KeptText(tmp.getRoot());
        k.write("a:b/c", text("r1"), "", 1);
        assertNull("a:b_c shares a:b/c's file name", k.read("a:b_c"));
        assertEquals(0, k.forget(Collections.singleton("a:b_c")));
        assertNotNull("never deleted for another id", k.read("a:b/c"));
    }

    @Test public void aTextIsDeletedOnlyForADeletableId() throws Exception {
        KeptText k = new KeptText(tmp.getRoot());
        k.write(TALK, text("r1"), "\"e1\"", 1);
        k.write("talk:ldsgc/ldsgc202510/13", text("r1"), "\"e1\"", 1);
        assertEquals(0, k.forget(Collections.<String>emptySet()));
        assertEquals(0, k.forget(null));
        assertEquals(1, k.forget(Arrays.asList("talk:ldsgc/ldsgc202510/13", "talk:ldsgc/ldsgc202510/99")));
        assertNotNull(k.read(TALK));
        assertNull(k.read("talk:ldsgc/ldsgc202510/13"));
        assertEquals(0, k.bytes("talk:ldsgc/ldsgc202510/13"));
    }

    @Test public void anUnreadableFileIsNoText() throws Exception {
        KeptText k = new KeptText(tmp.getRoot());
        Files.write(k.fileFor(TALK).toPath(), "{not json".getBytes(StandardCharsets.UTF_8));
        assertNull(k.read(TALK));
        assertNull(k.read("../x"));
    }

    /** Search reads kept texts on every keystroke: the parsed file is held while it is unchanged, read again once it changes. */
    @Test public void cachedReadHoldsTheTextUntilTheFileChanges() throws Exception {
        KeptText k = new KeptText(new File(tmp.getRoot(), "kept/text"));
        assertNull(k.readCached(TALK));
        k.write(TALK, text("r1"), "\"e1\"", 42);
        JSONObject a = k.readCached(TALK);
        assertEquals("r1", a.getJSONObject("text").getString("rev"));
        assertSame(a, k.readCached(TALK));
        k.write(TALK, text("r2"), "\"e1\"", 42);   // same length: the write itself says it changed
        JSONObject b = k.readCached(TALK);
        assertEquals("r2", b.getJSONObject("text").getString("rev"));
        // Changed behind its back (another length): the file's size says so.
        File f = k.fileFor(TALK);
        Files.write(f.toPath(), new JSONObject().put("id", TALK).put("etag", "\"e3\"").put("text", text("r3-longer")).put("savedAt", 1)
                .toString().getBytes(StandardCharsets.UTF_8));
        assertEquals("r3-longer", k.readCached(TALK).getJSONObject("text").getString("rev"));
        k.forget(Collections.singletonList(TALK));
        assertNull(k.readCached(TALK));
    }
}
