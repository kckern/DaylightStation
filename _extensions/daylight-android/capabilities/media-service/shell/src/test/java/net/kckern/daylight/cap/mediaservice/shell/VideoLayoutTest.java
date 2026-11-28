package net.kckern.daylight.cap.mediaservice.shell;

import static net.kckern.daylight.cap.mediaservice.shell.VideoLayout.Mode.*;
import static org.junit.Assert.*;

import org.junit.Test;

public class VideoLayoutTest {
    private static VideoLayout.Mode of(String kind, boolean landscape, boolean fullscreen, boolean pip, int w, int h) {
        return VideoLayout.of(kind, landscape, fullscreen, pip, w, h);
    }

    @Test public void aVideoInPortraitSitsInTheCoverFrame() {
        assertEquals(PORTRAIT_STAGE, of(MediaKind.VIDEO, false, false, false, 1920, 1080));
    }

    @Test public void aVideoInLandscapeIsFullscreenAtOnce() {
        assertEquals(LANDSCAPE_FULL, of(MediaKind.VIDEO, true, false, false, 1920, 1080));
        assertEquals(LANDSCAPE_FULL, of(MediaKind.VIDEO, true, true, false, 1920, 1080));
        assertEquals("a tall video too: the picture fits the window", LANDSCAPE_FULL, of(MediaKind.VIDEO, true, false, false, 1080, 1920));
    }

    @Test public void theFullscreenFlagInPortraitWaitsForTheRotationOfAWideVideo() {
        assertEquals(PORTRAIT_STAGE, of(MediaKind.VIDEO, false, true, false, 1920, 1080));
        assertEquals("size not known yet: wide until told", PORTRAIT_STAGE, of(MediaKind.VIDEO, false, true, false, 0, 0));
    }

    @Test public void aTallVideoFillsThePortraitWindowWithTheFlag() {
        assertEquals(LANDSCAPE_FULL, of(MediaKind.VIDEO, false, true, false, 1080, 1920));
        assertEquals(PORTRAIT_STAGE, of(MediaKind.VIDEO, false, false, false, 1080, 1920));
    }

    @Test public void pictureInPictureWinsOverEverythingForAVideo() {
        for (boolean landscape : new boolean[] { false, true })
            for (boolean full : new boolean[] { false, true })
                assertEquals(PIP, of(MediaKind.VIDEO, landscape, full, true, 1920, 1080));
    }

    @Test public void musicAndSpokenWordKeepTodaysLayoutWhateverTheWindowDoes() {
        for (String kind : new String[] { MediaKind.MUSIC, MediaKind.SPOKEN })
            for (boolean landscape : new boolean[] { false, true })
                for (boolean full : new boolean[] { false, true })
                    for (boolean pip : new boolean[] { false, true })
                        assertEquals(PORTRAIT_STAGE, of(kind, landscape, full, pip, 1920, 1080));
    }

    @Test public void onlyLandscapeFullAndPipHideChromeOrOverlay() {
        assertFalse(PORTRAIT_STAGE.immersive());
        assertTrue(LANDSCAPE_FULL.immersive());
        assertTrue(PIP.immersive());
        assertTrue(LANDSCAPE_FULL.overlaysControls());
        assertFalse(PIP.overlaysControls());
        assertFalse(PORTRAIT_STAGE.overlaysControls());
        assertTrue(PIP.hidesAllChrome());
        assertFalse(LANDSCAPE_FULL.hidesAllChrome());
    }

    @Test public void theSwipeDownToCloseOnlyWorksInThePortraitStage() {
        assertTrue(PORTRAIT_STAGE.allowsDismissSwipe());
        assertFalse(LANDSCAPE_FULL.allowsDismissSwipe());
        assertFalse(PIP.allowsDismissSwipe());
    }

    @Test public void theToggleAsksForLandscapeFromAWidePortraitStage() {
        assertEquals(VideoLayout.Toggle.ENTER_LANDSCAPE, VideoLayout.toggle(false, false, 1920, 1080));
        assertEquals("size unknown: wide", VideoLayout.toggle(false, false, 0, 0), VideoLayout.Toggle.ENTER_LANDSCAPE);
    }

    @Test public void theToggleFillsAPortraitWindowWithATallVideoAndGivesItBack() {
        assertEquals(VideoLayout.Toggle.ENTER_PORTRAIT_FULL, VideoLayout.toggle(false, false, 1080, 1920));
        assertEquals(VideoLayout.Toggle.EXIT_PORTRAIT_FULL, VideoLayout.toggle(false, true, 1080, 1920));
    }

    @Test public void theToggleLeavesLandscapeForPortrait() {
        assertEquals(VideoLayout.Toggle.EXIT_LANDSCAPE, VideoLayout.toggle(true, false, 1920, 1080));
        assertEquals(VideoLayout.Toggle.EXIT_LANDSCAPE, VideoLayout.toggle(true, true, 1920, 1080));
    }

    @Test public void theOrientationRequestIsReleasedOnlyOnceTheWindowHasTurned() {
        // Jellyfin's fix: never reset the request straight after setting it. The landscape
        // request is held while fullscreen is wanted (a reset would turn a portrait-held
        // phone straight back); leaving asks for portrait, which is released once it is there.
        assertFalse(VideoLayout.releaseRequest(VideoLayout.Request.LANDSCAPE, false));
        assertFalse(VideoLayout.releaseRequest(VideoLayout.Request.LANDSCAPE, true));
        assertFalse(VideoLayout.releaseRequest(VideoLayout.Request.PORTRAIT, true));
        assertTrue(VideoLayout.releaseRequest(VideoLayout.Request.PORTRAIT, false));
        assertFalse("nothing asked, nothing to release", VideoLayout.releaseRequest(VideoLayout.Request.NONE, false));
    }

    @Test public void theControlsAutoHideOnlyWhenOverlaidAndPlaying() {
        assertTrue(VideoLayout.autoHides(LANDSCAPE_FULL, true));
        assertFalse("paused: the controls stay", VideoLayout.autoHides(LANDSCAPE_FULL, false));
        assertFalse(VideoLayout.autoHides(PORTRAIT_STAGE, true));
        assertEquals(3000L, VideoLayout.AUTO_HIDE_MS);
    }
}
