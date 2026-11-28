package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

public class CarPolicyTest {
    private static TrackAnswer.Track track(boolean video) {
        TrackAnswer.Track t = new TrackAnswer.Track("plex:1", "https://kiosk.example/s/1", "T", "", "", null, "", 0);
        t.video = video;
        return t;
    }

    @Test public void aCarGetsNoVideo() {
        assertFalse(CarPolicy.accepts(true, Collections.singletonList(track(true))));
        assertFalse("one video in a queue refuses the whole answer", CarPolicy.accepts(true, Arrays.asList(track(false), track(true))));
    }

    @Test public void aCarGetsAudioAndThePhoneGetsEverything() {
        assertTrue(CarPolicy.accepts(true, Arrays.asList(track(false), track(false))));
        assertTrue(CarPolicy.accepts(false, Collections.singletonList(track(true))));
        assertTrue(CarPolicy.accepts(true, Collections.<TrackAnswer.Track>emptyList()));
    }
}
