package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PreviewFallbackTest {
    private static final String ID = "dQw4w9WgXcQ";
    private static final String THUMB = "https://i.ytimg.com/vi/" + ID + "/maxresdefault.jpg";

    @Test public void aShortLinkIsAYouTubeVideoWithItsOwnThumbnail() {
        PreviewFallback f = PreviewFallback.of("https://youtu.be/" + ID + "?si=abc");
        assertEquals("YouTube video", f.title);
        assertEquals(THUMB, f.thumbnail);
    }

    @Test public void theWatchShortsAndEmbedFormsAreFound() {
        for (String link : new String[] { "https://www.youtube.com/watch?v=" + ID, "https://m.youtube.com/watch?feature=share&v=" + ID,
                "https://music.youtube.com/watch?v=" + ID + "&list=x", "https://www.youtube.com/shorts/" + ID, "https://youtube.com/embed/" + ID,
                "https://www.youtube.com/live/" + ID + "?feature=share" }) {
            PreviewFallback f = PreviewFallback.of("Look at this " + link + " great");
            assertEquals(link, "YouTube video", f.title);
            assertEquals(link, THUMB, f.thumbnail);
        }
    }

    @Test public void aYouTubeLinkWithNoVideoIdStillSaysYouTubeButHasNoPicture() {
        PreviewFallback f = PreviewFallback.of("https://www.youtube.com/@somechannel");
        assertEquals("YouTube video", f.title);
        assertNull(f.thumbnail);
        assertNull(PreviewFallback.of("https://youtu.be/short").thumbnail);
    }

    @Test public void anotherLinkIsJustAVideoWithNoPicture() {
        PreviewFallback f = PreviewFallback.of("https://vimeo.com/123456");
        assertEquals("Video", f.title);
        assertNull(f.thumbnail);
        assertEquals("a look-alike host is not YouTube", "Video", PreviewFallback.of("https://notyoutube.com/watch?v=" + ID).title);
        assertEquals("Video", PreviewFallback.of("https://youtube.com.evil.example/watch?v=" + ID).title);
    }

    @Test public void theLinkTextIsNeverTheTitle() {
        for (String text : new String[] { "https://youtu.be/" + ID, "https://example.com/some/very/long/path?with=query", "see https://x.example/a" }) {
            assertFalse(text, PreviewFallback.of(text).title.contains("http"));
        }
    }

    @Test public void textWithNoLinkKeepsItsFirstLine() {
        assertEquals("A note about a talk", PreviewFallback.of("A note about a talk").title);
        assertEquals("Video", PreviewFallback.of("  ").title);
    }
}
