package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class EphemeralTest {
    @Test public void aShareIdIsEphemeral() {
        assertTrue(Ephemeral.isShare("share:s0123456789ab"));
        assertTrue("a leaf media id too", Ephemeral.isShare("p:share:s0123456789ab"));
    }

    @Test public void everythingElseIsKept() {
        assertFalse(Ephemeral.isShare("plex:1"));
        assertFalse(Ephemeral.isShare("c:plex:1"));
        assertFalse(Ephemeral.isShare("sharepoint:1"));
        assertFalse(Ephemeral.isShare(""));
        assertFalse(Ephemeral.isShare(null));
    }
}
