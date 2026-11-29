package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ScreenCommandsAckTest {
    @Test public void aCommandsReplyAcknowledgesTheControlItWasFor() throws Exception {
        assertEquals("play", ScreenCommands.controlOf(ScreenCommands.playWhenReady("office", true)));
        assertEquals("play", ScreenCommands.controlOf(ScreenCommands.playWhenReady("office", false)));
        assertEquals("volume", ScreenCommands.controlOf(ScreenCommands.volume("office", 40)));
        assertEquals("seek", ScreenCommands.controlOf(ScreenCommands.seek("office", java.util.Arrays.asList("a", "b"), 0, 0, 80_000, androidx.media3.common.Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)));
        assertEquals("seek", ScreenCommands.controlOf(ScreenCommands.seek("office", java.util.Arrays.asList("a", "b"), 0, 0, 0, androidx.media3.common.Player.COMMAND_SEEK_FORWARD)));
        assertEquals("item", ScreenCommands.controlOf(ScreenCommands.seek("office", java.util.Arrays.asList("a", "b"), 0, 1, 0, androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT)));
        assertEquals("item", ScreenCommands.controlOf(ScreenCommands.seek("office", java.util.Arrays.asList("a", "b"), 0, 1, 0, androidx.media3.common.Player.COMMAND_SEEK_TO_MEDIA_ITEM)));
        assertEquals("queue", ScreenCommands.controlOf(ScreenCommands.remove("office", java.util.Arrays.asList("a", "b"), 1, 2).get(0)));
        assertEquals("", ScreenCommands.controlOf(ScreenCommands.shuffle("office", true)));
        assertEquals("", ScreenCommands.controlOf(null));
    }

    @Test public void onlyAnAnsweredOkIsAnAck() throws Exception {
        assertTrue(ScreenCommands.acked(new org.json.JSONObject("{\"ok\":true,\"status\":200}")));
        assertFalse(ScreenCommands.acked(new org.json.JSONObject("{\"ok\":true,\"status\":409}")));
        assertFalse(ScreenCommands.acked(new org.json.JSONObject("{\"ok\":true,\"status\":502}")));
        assertFalse(ScreenCommands.acked(null));
    }
}
