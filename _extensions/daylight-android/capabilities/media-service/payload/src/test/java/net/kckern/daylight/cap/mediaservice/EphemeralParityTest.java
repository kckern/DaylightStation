package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Paths;

/** The payload's copy of the share rule agrees with the shell's, through one list of ids both read. */
public class EphemeralParityTest {
    @Test public void theRuleAgreesWithTheSharedFixture() throws Exception {
        int cases = 0;
        for (String line : Files.readAllLines(Paths.get("..", "ephemeral-ids.txt"))) {
            if (line.startsWith("#") || line.trim().isEmpty()) continue;
            String[] parts = line.split(" ", 2);
            assertEquals(line, "true".equals(parts[0]), Ephemeral.isShare(parts.length > 1 ? parts[1] : ""));
            cases++;
        }
        assertTrue(cases >= 8);
    }
}
