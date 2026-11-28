package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class VideoFieldsTest {
    private static TrackAnswer.Track track() {
        return new TrackAnswer.Track("plex:1", "https://kiosk.example/api/v1/proxy/plex/stream/1", "T", "", "", null, "", 0);
    }

    @Test public void aVideoSurvivesTheSavedQueueWithItsMime() throws Exception {
        JSONObject saved = new JSONObject();
        VideoFields.write(saved, true, "application/x-mpegURL");
        assertTrue(saved.getBoolean("vd"));
        assertEquals("application/x-mpegURL", saved.getString("mime"));
        TrackAnswer.Track back = track();
        VideoFields.read(saved, back);
        assertTrue(back.video);
        assertEquals("application/x-mpegURL", back.mime);
    }

    @Test public void aProgressiveVideoSavesNoMimeAndAnAudioTrackSavesNothing() throws Exception {
        JSONObject saved = new JSONObject();
        VideoFields.write(saved, true, null);
        assertTrue(saved.getBoolean("vd"));
        assertFalse(saved.has("mime"));
        JSONObject audio = new JSONObject();
        VideoFields.write(audio, false, "application/x-mpegURL");
        assertEquals("an audio track never carries a mime", 0, audio.length());
        TrackAnswer.Track back = track();
        VideoFields.read(audio, back);
        assertFalse(back.video);
        assertNull(back.mime);
    }

    @Test public void aMimeWithoutTheVideoFlagIsIgnoredAndTheItemMimeIsDecidedHere() throws Exception {
        TrackAnswer.Track t = track();
        VideoFields.read(new JSONObject("{\"mime\":\"application/x-mpegURL\"}"), t);
        assertNull(t.mime);
        assertNull(VideoFields.mimeFor(t));
        t.video = true;
        t.mime = "application/x-mpegURL";
        assertEquals("application/x-mpegURL", VideoFields.mimeFor(t));
    }
}
