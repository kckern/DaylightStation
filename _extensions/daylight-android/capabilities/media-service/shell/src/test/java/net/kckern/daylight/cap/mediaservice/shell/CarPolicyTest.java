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

    /** A video already playing when a car connects: paused, and the car's transport is refused while it is current. */
    @Test public void aCarConnectingToAVideoPausesItAndTakesNoTransport() {
        assertTrue(CarPolicy.pausesOnConnect(true, true));
        assertFalse("another controller is not a car", CarPolicy.pausesOnConnect(false, true));
        assertFalse("music is the car's own", CarPolicy.pausesOnConnect(true, false));
        for (int command : new int[] { androidx.media3.common.Player.COMMAND_PLAY_PAUSE, androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT,
                androidx.media3.common.Player.COMMAND_SEEK_FORWARD, androidx.media3.common.Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM }) {
            assertTrue(CarPolicy.refusesCommand(true, true, command));
            assertFalse(CarPolicy.refusesCommand(true, false, command));
            assertFalse(CarPolicy.refusesCommand(false, true, command));
        }
        assertFalse("reading what plays is not a command it is refused", CarPolicy.refusesCommand(true, true, androidx.media3.common.Player.COMMAND_GET_CURRENT_MEDIA_ITEM));
    }

    /** A conference talk is a spoken item with a picture, never a video: a car takes it (readalong spec 7.4) and its transport. */
    @Test public void aCarTakesATalkWithItsPicture() {
        TrackAnswer.Track talk = new TrackAnswer.Track("talk:ldsgc/ldsgc202510/12", "https://kiosk.example/s/talk/12?stream=audio", "T", "", "", null, "text:talk/ldsgc/ldsgc202510", 0);
        talk.video = false;
        talk.picture = true;
        assertTrue(CarPolicy.accepts(true, Collections.singletonList(talk)));
        assertTrue(CarPolicy.accepts(true, Arrays.asList(track(false), talk)));
        assertFalse("a talk is not a video: the car is not paused", CarPolicy.pausesOnConnect(true, talk.video));
    }
}
