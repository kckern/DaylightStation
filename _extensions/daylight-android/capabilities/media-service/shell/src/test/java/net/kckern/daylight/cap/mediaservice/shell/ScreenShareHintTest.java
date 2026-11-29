package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ScreenShareHintTest {
    @Test public void aShareThisPhoneStartedKeepsItsPreviewArtAndByline() {
        ScreenShareHint.clearForTests();
        ScreenShareHint.put("share:s0123456789ab", "https://home.example/api/v1/share/jobs/s0123456789ab/thumbnail", "A Channel \u00b7 YouTube");
        ScreenShareHint h = ScreenShareHint.of("share:s0123456789ab");
        assertEquals("A Channel \u00b7 YouTube", h.byline);
        assertEquals("https://home.example/api/v1/share/jobs/s0123456789ab/thumbnail", h.art);
        assertNull(ScreenShareHint.of("share:sffffffffffff"));
        assertNull(ScreenShareHint.of("plex:5"));
    }

    @Test public void theBylineIsTheSnapshotsWordsFirstThenTheHintThenTheScreen() {
        ScreenShareHint.clearForTests();
        ScreenShareHint.put("share:s0123456789ab", "", "Hinted");
        ScreenSnapshot.Entry withChannel = new ScreenSnapshot.Entry("q", "share:s0123456789ab", "T", "", 1000, "video", "Real Channel", "youtube");
        ScreenSnapshot.Entry bare = new ScreenSnapshot.Entry("q", "share:s0123456789ab", "T", "", 1000, "video", "", "");
        assertEquals("Real Channel \u00b7 YouTube", ScreenShareHint.byline(withChannel, "Office"));
        assertEquals("Hinted", ScreenShareHint.byline(bare, "Office"));
        ScreenSnapshot.Entry other = new ScreenSnapshot.Entry("q", "share:sffffffffffff", "T", "", 1000, "video", "", "");
        assertEquals("the screen's name stands when nothing else is known", "Office", ScreenShareHint.byline(other, "Office"));
    }

    @Test public void theHintsArtBeatsASnapshotThumbnailThatMayNotLoad() {
        ScreenShareHint.clearForTests();
        ScreenShareHint.put("share:s0123456789ab", "https://home.example/a.jpg", "x");
        ScreenSnapshot.Entry e = new ScreenSnapshot.Entry("q", "share:s0123456789ab", "T", "https://home.example/api/v1/share/jobs/s0123456789ab/thumbnail", 1000, "video", "", "");
        assertEquals("https://home.example/a.jpg", ScreenShareHint.art(e));
        ScreenSnapshot.Entry plain = new ScreenSnapshot.Entry("q", "plex:5", "T", "https://home.example/t.jpg", 1000, "audio", "", "");
        assertEquals("https://home.example/t.jpg", ScreenShareHint.art(plain));
    }

    @Test public void aProviderIsNamedAsTheWorldKnowsIt() {
        assertEquals("YouTube", ScreenShareHint.providerName("youtube"));
        assertEquals("Vimeo", ScreenShareHint.providerName("vimeo"));
        assertEquals("Odysee", ScreenShareHint.providerName("odysee"));
        assertEquals("", ScreenShareHint.providerName(""));
        assertEquals("", ScreenShareHint.providerName(null));
    }

    @Test public void theHintIsKeyedByTheSharesContentIdAndSurvivesARestart() throws Exception {
        java.io.File f = java.io.File.createTempFile("hints", ".json");
        f.deleteOnExit();
        ScreenShareHint.clearForTests();
        ScreenShareHint.persistTo(f);
        ShareStart s = ShareStart.of("s0123456789ab", "office", "T", "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", "C", 10);
        ScreenShareHint.put(s.contentId(), s.art, s.channel);
        assertEquals("share:s0123456789ab", s.contentId());
        // The screen's queue entry names the same id: the hint is found by it, never by another job's.
        ScreenSnapshot.Entry mine = new ScreenSnapshot.Entry("q1", "share:s0123456789ab", "T", "", -1);
        ScreenSnapshot.Entry other = new ScreenSnapshot.Entry("q2", "share:s999999999999", "T", "", -1);
        assertEquals("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", ScreenShareHint.art(mine));
        assertEquals("", ScreenShareHint.art(other));
        // A new process: memory empty, the file read back.
        ScreenShareHint.clearForTests();
        ScreenShareHint.persistTo(f);
        assertEquals("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", ScreenShareHint.art(mine));
        assertEquals("C", ScreenShareHint.byline(mine, "Office"));
        ScreenShareHint.clearForTests();
    }

    @Test public void thePersistedHintsAreCappedAtTwenty() throws Exception {
        java.io.File f = java.io.File.createTempFile("hints", ".json");
        f.deleteOnExit();
        ScreenShareHint.clearForTests();
        ScreenShareHint.persistTo(f);
        for (int i = 0; i < 25; i++) ScreenShareHint.put("share:s" + String.format("%012x", i), "https://h/" + i, "c");
        ScreenShareHint.clearForTests();
        ScreenShareHint.persistTo(f);
        assertNull(ScreenShareHint.of("share:s" + String.format("%012x", 0)));
        assertNotNull(ScreenShareHint.of("share:s" + String.format("%012x", 24)));
        ScreenShareHint.clearForTests();
    }
}
