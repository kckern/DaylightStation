package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** Home's text kind and a talk's picture, from the payload's answer through the saved queue. */
public class TextKindExtraTest {
    private static TrackAnswer.Track track(String id) {
        return new TrackAnswer.Track(id, "https://h/" + id, "x", "", "", null, "", 0);
    }

    @Test public void theAnswerParsesTextKindAndPicture() throws Exception {
        JSONObject reply = new JSONObject("{\"ok\":true,\"tracks\":[{\"id\":\"talk:a/b/1\",\"url\":\"https://h/x.mp4\",\"title\":\"T\",\"durationMs\":1000,"
                + "\"textKind\":\"talk\",\"picture\":true,\"mime\":\"video/mp4\",\"longForm\":true}]}");
        TrackAnswer.Track t = TrackAnswer.parse(reply.toString()).tracks.get(0);
        assertEquals("talk", t.textKind);
        assertTrue(t.picture);
        assertFalse(t.video);
        assertTrue(t.longForm);
        assertEquals("video/mp4", VideoFields.mimeFor(t));
    }

    @Test public void anAnswerWithoutTheFieldsIsPlainAndAnUnknownKindIsDropped() throws Exception {
        JSONObject reply = new JSONObject("{\"ok\":true,\"tracks\":[{\"id\":\"plex:1\",\"url\":\"https://h/1\",\"title\":\"T\"},"
                + "{\"id\":\"plex:2\",\"url\":\"https://h/2\",\"title\":\"T\",\"textKind\":\"comic\",\"mime\":\"video/mp4\"}]}");
        TrackAnswer answer = TrackAnswer.parse(reply.toString());
        for (TrackAnswer.Track t : answer.tracks) {
            assertEquals("", t.textKind);
            assertFalse(t.picture);
            assertNull(VideoFields.mimeFor(t));
        }
    }

    @Test public void theSavedQueueKeepsTextKindAndPicture() throws Exception {
        JSONObject saved = new JSONObject();
        TextFields.write(saved, "hymn", false);
        assertEquals("hymn", saved.getString("tk"));
        assertFalse(saved.has("pc"));
        TrackAnswer.Track back = track("singalong:hymn/5");
        TextFields.read(saved, back);
        assertEquals("hymn", back.textKind);
        assertFalse(back.picture);
    }

    @Test public void aSavedTalkComesBackWithItsPictureAndItsMime() throws Exception {
        JSONObject saved = new JSONObject();
        TextFields.write(saved, "talk", true);
        assertEquals("talk", saved.getString("tk"));
        assertTrue(saved.getBoolean("pc"));
        TrackAnswer.Track back = track("talk:a/b/1");
        TextFields.read(saved, back);
        assertEquals("talk", back.textKind);
        assertTrue(back.picture);
        assertFalse(back.video);
        assertEquals("video/mp4", VideoFields.mimeFor(back));
    }

    @Test public void aPlainSavedItemWritesAndReadsNothing() throws Exception {
        JSONObject saved = new JSONObject();
        TextFields.write(saved, "", false);
        TextFields.write(saved, null, false);
        assertEquals(0, saved.length());
        TrackAnswer.Track back = track("plex:1");
        TextFields.read(new JSONObject("{\"tk\":\"comic\"}"), back);
        assertEquals("", back.textKind);
        assertFalse(back.picture);
        assertNull(back.mime);
    }
}
