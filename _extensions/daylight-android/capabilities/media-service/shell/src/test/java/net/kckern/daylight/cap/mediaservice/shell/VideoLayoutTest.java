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

    @Test public void thePictureIsTheWindowOnlyWhenItIsWhatTheStageShows() {
        assertTrue(VideoLayout.pictureShown(true, VideoStage.State.HIDDEN, false, true));
        assertTrue(VideoLayout.pictureShown(false, VideoStage.State.PLAYING, true, false));
        assertTrue(VideoLayout.pictureShown(false, VideoStage.State.POSTER, true, false));
        assertFalse(VideoLayout.pictureShown(false, VideoStage.State.HIDDEN, true, false));
        assertFalse("the queue stage", VideoLayout.pictureShown(false, VideoStage.State.PLAYING, false, false));
        assertFalse("the D-pad", VideoLayout.pictureShown(false, VideoStage.State.PLAYING, true, true));
    }

    @Test public void theExitButtonStaysWhenFullscreenIsOnEvenInAnError() {
        assertTrue(VideoLayout.showsFullscreenButton(LANDSCAPE_FULL, false, VideoStage.State.ERROR, true));
        assertTrue(VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, true, VideoStage.State.ERROR, true));
        assertTrue("fullscreen asked, queue stage open", VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, true, VideoStage.State.PLAYING, false));
        assertFalse("portrait error: nothing to enlarge", VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, false, VideoStage.State.ERROR, true));
        assertFalse(VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, false, VideoStage.State.HIDDEN, true));
        assertFalse(VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, false, VideoStage.State.PLAYING, false));
        assertTrue(VideoLayout.showsFullscreenButton(PORTRAIT_STAGE, false, VideoStage.State.PLAYING, true));
        assertFalse("the small window", VideoLayout.showsFullscreenButton(PIP, true, VideoStage.State.PLAYING, true));
    }

    @Test public void theControlsNeverHideUnderAFingerOrForTalkBack() {
        assertTrue(VideoLayout.autoHides(LANDSCAPE_FULL, true, false, false));
        assertFalse("a drag is on", VideoLayout.autoHides(LANDSCAPE_FULL, true, false, true));
        assertFalse("touch exploration is on", VideoLayout.autoHides(LANDSCAPE_FULL, true, true, false));
        assertFalse(VideoLayout.autoHides(LANDSCAPE_FULL, false, false, false));
    }

    @Test public void backLeavesFullscreenBeforeItClosesThePlayer() {
        assertTrue(VideoLayout.backExitsFullscreen(LANDSCAPE_FULL));
        assertFalse(VideoLayout.backExitsFullscreen(PORTRAIT_STAGE));
        assertFalse(VideoLayout.backExitsFullscreen(PIP));
    }

    @Test public void theOverlaidPlayerTakesTheWholeColumnSoNoStripIsLeftBelowThePicture() {
        // A negative margin does not add to a weighted child's share, so the height is given outright.
        assertEquals(1080, VideoLayout.overlaidPlayerHeight(1080, 0, 0));
        assertEquals(1070, VideoLayout.overlaidPlayerHeight(1080, 10, 0));
        assertEquals(1060, VideoLayout.overlaidPlayerHeight(1080, 10, 10));
        assertEquals("not laid out yet: 0 means the weighted share stays", 0, VideoLayout.overlaidPlayerHeight(0, 0, 0));
        assertEquals(0, VideoLayout.overlaidPlayerHeight(5, 10, 10));
    }

    @Test public void overTheFullscreenPictureTheInkIsLightWhateverTheTheme() {
        assertEquals(0xffffffff, VideoLayout.overlayInk(LANDSCAPE_FULL, 0xff123456));
        assertEquals(0xffffffff, VideoLayout.overlayInk(PIP, 0xff123456));
        assertEquals("the theme's own in the portrait stage", 0xff123456, VideoLayout.overlayInk(PORTRAIT_STAGE, 0xff123456));
        assertEquals(0xccffffff, VideoLayout.overlayMuted(LANDSCAPE_FULL, 0xff123456));
        assertEquals(0xff654321, VideoLayout.overlayMuted(PORTRAIT_STAGE, 0xff654321));
    }

    @Test public void theErrorOverlaysContentStaysAboveTheDeck() {
        assertEquals(300, VideoLayout.errorBottomInset(LANDSCAPE_FULL, 300));
        assertEquals(0, VideoLayout.errorBottomInset(PORTRAIT_STAGE, 300));
        assertEquals(0, VideoLayout.errorBottomInset(LANDSCAPE_FULL, -5));
    }

    /** A 16:9 picture in a tall stage sits against the deck, so the gap is above it and not between it and the seek bar. */
    @Test public void aVideoFrameSitsOnTheDeckAndMusicStaysCentred() {
        assertEquals(android.view.Gravity.CENTER_HORIZONTAL | android.view.Gravity.BOTTOM, VideoLayout.frameGravity(true));
        assertEquals(android.view.Gravity.CENTER, VideoLayout.frameGravity(false));
    }

    @Test public void theSurfaceIsAttachedOnlyOnceTheLayoutIsDecided() {
        assertFalse(VideoLayout.surfaceMayAttach(false, true));
        assertTrue(VideoLayout.surfaceMayAttach(true, true));
        assertFalse(VideoLayout.surfaceMayAttach(true, false));
    }
}
