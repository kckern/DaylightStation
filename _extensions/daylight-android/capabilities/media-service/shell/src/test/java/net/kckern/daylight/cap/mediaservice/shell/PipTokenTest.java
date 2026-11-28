package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PipTokenTest {
    @Test public void onlyThisProcessesTokenIsAccepted() {
        assertTrue(PipToken.accepts(PipToken.current(), PipToken.current()));
        assertFalse(PipToken.accepts(PipToken.current(), null));
        assertFalse(PipToken.accepts(PipToken.current(), ""));
        assertFalse(PipToken.accepts(PipToken.current(), "0000"));
        assertFalse(PipToken.accepts(null, "x"));
        assertFalse(PipToken.accepts("", ""));
    }

    @Test public void theTokenIsLongAndNotGuessable() {
        assertEquals(32, PipToken.current().length());
    }
}
