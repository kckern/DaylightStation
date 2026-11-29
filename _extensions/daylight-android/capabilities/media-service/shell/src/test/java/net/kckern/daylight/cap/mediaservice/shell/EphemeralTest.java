package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** A shared video is ephemeral on the phone: never kept, never restored, never remembered. */
public class EphemeralTest {
    @Test public void aShareIdIsEphemeral() {
        assertTrue(Ephemeral.isShare("share:s0123456789ab"));
        assertTrue(Ephemeral.isShare("p:share:s0123456789ab"));
        assertFalse(Ephemeral.isShare("plex:1"));
        assertFalse(Ephemeral.isShare("sharepoint:1"));
        assertFalse(Ephemeral.isShare(null));
        assertFalse(Ephemeral.isShare(""));
    }

    @Test public void aShareIsNeverAutoKeptWhateverItsLength() {
        long twoHours = 2 * 3600_000L;
        assertFalse(AutoKeepRules.eligible("share:s0123456789ab", false, "", twoHours));
        assertFalse("not even if it is called audio", AutoKeepRules.eligible("share:s0123456789ab", false, "plex:9", twoHours));
        assertTrue("a long book still is", AutoKeepRules.eligible("plex:1", false, "", twoHours));
        assertFalse(AutoKeepRules.eligible("plex:1", true, "", twoHours));
    }

    @Test public void aShareIsNeverKept() {
        assertFalse(KeepRules.mayKeep("share:s0123456789ab", false));
        assertFalse(KeepRules.mayKeep("plex:1", true));
        assertTrue(KeepRules.mayKeep("plex:1", false));
    }

    @Test public void aSavedQueueDoesNotBringAShareBack() throws Exception {
        JSONObject saved = new JSONObject().put("id", "share:s0123456789ab").put("url", "https://x.example/media").put("title", "A clip");
        assertNull(QueueState.ITEMS.read(saved));
    }

    @Test public void theShellsRuleAgreesWithTheSharedFixture() throws Exception {
        for (String line : java.nio.file.Files.readAllLines(java.nio.file.Paths.get("..", "ephemeral-ids.txt"))) {
            if (line.startsWith("#") || line.trim().isEmpty()) continue;
            String[] parts = line.split(" ", 2);
            String id = parts.length > 1 ? parts[1] : "";
            assertEquals(line, "true".equals(parts[0]), Ephemeral.isShare(id));
            assertEquals(line, "true".equals(parts[0]), net.kckern.daylight.shellkit.EphemeralIds.isShare(id));
        }
    }
}
