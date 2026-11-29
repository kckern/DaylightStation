package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ArtFrameTest {
    @Test public void aPortraitPosterWithNoBackdropGetsItsOwnShape() {
        assertEquals(1.5f, ArtFrame.ratio(true, 600, 900), 0.001f);
        assertEquals("no crop: the picture fits the frame whole", ArtFrame.Fit.WHOLE, ArtFrame.fit(true));
    }

    @Test public void aBackdropIsPreferredForAVideoAndFillsTheWideFrame() {
        assertEquals("https://h/backdrop", ArtFrame.pick(true, "https://h/backdrop", "https://h/poster"));
        assertEquals(9f / 16f, ArtFrame.ratio(true, 1920, 1080), 0.001f);
    }

    @Test public void noBackdropOrNotAVideoUsesTheArt() {
        assertEquals("https://h/poster", ArtFrame.pick(true, "", "https://h/poster"));
        assertEquals("https://h/poster", ArtFrame.pick(true, null, "https://h/poster"));
        assertEquals("a song has no backdrop", "https://h/cover", ArtFrame.pick(false, "https://h/b", "https://h/cover"));
        assertEquals("only https", "https://h/poster", ArtFrame.pick(true, "http://h/b", "https://h/poster"));
    }

    @Test public void squareArtStaysSquare() {
        assertEquals(1f, ArtFrame.ratio(false, 500, 500), 0.001f);
        assertEquals(1f, ArtFrame.ratio(true, 500, 500), 0.001f);
    }

    @Test public void aYouTubeThumbnailIsSixteenByNine() {
        assertEquals(9f / 16f, ArtFrame.ratio(true, 480, 270), 0.001f);
    }

    @Test public void veryWideOrVeryTallArtIsFittedInsideTheLimits() {
        assertEquals("a 2.39:1 still sits in a 16:9 frame, letterboxed", 9f / 16f, ArtFrame.ratio(true, 2390, 1000), 0.001f);
        assertEquals("a 1:3 strip stops at 2:3", 1.5f, ArtFrame.ratio(true, 300, 900), 0.001f);
    }

    @Test public void theBitmapsSizeIsNotKnownYetSoThePlaceholderHasTheExpectedShape() {
        assertEquals(1.5f, ArtFrame.placeholder(true, false, true), 0.001f);
        assertEquals("a film with a backdrop", 9f / 16f, ArtFrame.placeholder(true, true, true), 0.001f);
        assertEquals("an episode or a share", 9f / 16f, ArtFrame.placeholder(true, false, false), 0.001f);
        assertEquals(1f, ArtFrame.placeholder(false, false, false), 0.001f);
        assertEquals("size unknown (0): the placeholder", 1.5f, ArtFrame.ratioOr(true, 0, 0, 1.5f), 0.001f);
    }
}
