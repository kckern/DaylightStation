package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;

public class PendingAnchorsTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static JSONObject anchor(String id, int block, long pos, long at) throws Exception {
        return new JSONObject().put("id", id).put("block", block).put("positionMs", pos).put("rev", "r").put("observedAt", at);
    }

    @Test public void theNewestAnchorPerBlockWaits() throws Exception {
        File file = new File(tmp.getRoot(), "a.json");
        PendingAnchors p = new PendingAnchors(file);
        p.keep(anchor("talk:x", 3, 1000, 10));
        p.keep(anchor("talk:x", 3, 1500, 20));
        p.keep(anchor("talk:x", 4, 3000, 15));
        List<JSONObject> w = p.waiting();
        assertEquals(2, w.size());
        assertEquals("oldest first", 4, w.get(0).getInt("block"));
        assertEquals(1500, w.get(1).getLong("positionMs"));
        p.sent("talk:x", 3);
        assertEquals("persisted", 1, new PendingAnchors(file).waiting().size());
    }

    @Test public void anOlderAnchorNeverReplacesANewerOne() throws Exception {
        PendingAnchors p = new PendingAnchors(new File(tmp.getRoot(), "a.json"));
        p.keep(anchor("talk:x", 3, 1500, 20));
        p.keep(anchor("talk:x", 3, 1000, 10));
        assertEquals(1500, p.waiting().get(0).getLong("positionMs"));
    }

    @Test public void aBadIdOrBlockIsNotKept() throws Exception {
        PendingAnchors p = new PendingAnchors(new File(tmp.getRoot(), "a.json"));
        p.keep(anchor("not an id", 3, 1, 1));
        p.keep(anchor("talk:x", -1, 1, 1));
        assertTrue(p.isEmpty());
    }

    @Test public void pastTheLimitTheOldestGoes() throws Exception {
        PendingAnchors p = new PendingAnchors(new File(tmp.getRoot(), "a.json"));
        for (int i = 0; i <= PendingAnchors.MAX; i++) p.keep(anchor("talk:x", i, i, 100 + i));
        List<JSONObject> w = p.waiting();
        assertEquals(PendingAnchors.MAX, w.size());
        assertEquals(1, w.get(0).getInt("block"));
    }

    @Test public void anUnreadableFileIsSetAsideNotOverwritten() throws Exception {
        File file = new File(tmp.getRoot(), "a.json");
        Files.write(file.toPath(), "{not json".getBytes(StandardCharsets.UTF_8));
        PendingAnchors p = new PendingAnchors(file);
        p.keep(anchor("talk:x", 1, 1, 1));
        assertEquals(1, p.waiting().size());
        File[] aside = tmp.getRoot().listFiles((d, n) -> n.startsWith("a.json.unreadable-"));
        assertNotNull(aside);
        assertEquals(1, aside.length);
    }

    @Test public void whetherAnyWaitIsHeldInMemory() throws Exception {
        File file = new File(tmp.getRoot(), "a.json");
        PendingAnchors p = new PendingAnchors(file);
        assertTrue(p.isEmpty());
        p.keep(anchor("talk:x", 1, 1, 1));
        assertFalse(p.isEmpty());
        assertTrue("read from the file once", new PendingAnchors(file).isEmpty() == false);
        assertTrue(file.delete());
        assertFalse("from memory, not the file", p.isEmpty());
        p.keep(anchor("talk:x", 2, 1, 2));
        p.sent("talk:x", 1);
        p.sent("talk:x", 2);
        assertTrue(p.isEmpty());
    }
}
