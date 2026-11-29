package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;
import java.util.List;

public class DecoderPreferenceTest {
    @Test public void softwareComesFirstWhenPreferredAndTheRestKeepTheirOrder() {
        List<String> infos = Arrays.asList("hw.a", "sw.b", "hw.c", "sw.d");
        assertEquals(Arrays.asList("sw.b", "sw.d", "hw.a", "hw.c"), DecoderPreference.ordered(infos, s -> s.startsWith("sw"), true));
        assertEquals("not preferred: the platform's order", infos, DecoderPreference.ordered(infos, s -> s.startsWith("sw"), false));
        assertEquals(Arrays.asList("hw.a"), DecoderPreference.ordered(Arrays.asList("hw.a"), s -> false, true));
    }
}
