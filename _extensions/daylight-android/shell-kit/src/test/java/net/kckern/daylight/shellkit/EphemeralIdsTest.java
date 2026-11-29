package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Paths;

public class EphemeralIdsTest {
    @Test public void theRuleAgreesWithTheSharedFixture() throws Exception {
        int cases = 0;
        for (String line : Files.readAllLines(Paths.get("..", "capabilities", "media-service", "ephemeral-ids.txt"))) {
            if (line.startsWith("#") || line.trim().isEmpty()) continue;
            String[] parts = line.split(" ", 2);
            assertEquals(line, "true".equals(parts[0]), EphemeralIds.isShare(parts.length > 1 ? parts[1] : ""));
            cases++;
        }
        assertTrue(cases >= 8);
    }

    @Test public void nullIsNotAShare() { assertFalse(EphemeralIds.isShare(null)); }
}
