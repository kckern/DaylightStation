package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import net.kckern.daylight.cap.mediaservice.shell.VideoStage.State;

public class VideoStageTest {
    private static VideoStage playingVideo() {
        VideoStage s = new VideoStage();
        s.setItem(true, false, "plex:1");
        s.onFirstFrame();
        return s;
    }

    @Test public void aNewStageIsHidden() { assertEquals(State.HIDDEN, new VideoStage().state()); }

    @Test public void aVideoShowsItsPosterUntilTheFirstFrame() {
        VideoStage s = new VideoStage();
        s.setItem(true, false, "plex:1");
        assertEquals(State.POSTER, s.state());
        assertFalse(s.hidesPoster());
        s.onFirstFrame();
        assertEquals(State.PLAYING, s.state());
        assertTrue(s.hidesPoster());
    }

    @Test public void notAVideoIsHidden() {
        VideoStage s = new VideoStage();
        s.setItem(false, false, "mp3:1");
        assertEquals(State.HIDDEN, s.state());
        s.onFirstFrame();
        assertEquals(State.HIDDEN, s.state());
        assertFalse(s.hidesPoster());
    }

    @Test public void aScreenTargetIsAlwaysHidden() {
        VideoStage s = new VideoStage();
        s.setItem(true, true, "plex:1");
        assertEquals(State.HIDDEN, s.state());
        s.onFirstFrame();
        s.onError();
        assertEquals(State.HIDDEN, s.state());
        assertFalse(s.wantsSurface());
    }

    @Test public void turningRemoteHidesAPlayingVideo() {
        VideoStage s = playingVideo();
        s.setItem(true, true, "plex:1");
        assertEquals(State.HIDDEN, s.state());
        s.setItem(true, false, "plex:1");
        assertEquals("the poster comes back, not stale frames", State.POSTER, s.state());
    }

    @Test public void bufferingShowsOnlyAfterTheFirstFrame() {
        VideoStage s = new VideoStage();
        s.setItem(true, false, "plex:1");
        s.onBuffering(true);
        assertEquals("the poster already covers the wait", State.POSTER, s.state());
        s.onBuffering(false);
        s.onFirstFrame();
        s.onBuffering(true);
        assertEquals(State.BUFFERING, s.state());
        s.onBuffering(false);
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void anErrorShowsUntilTriedAgain() {
        VideoStage s = playingVideo();
        s.onError();
        assertEquals(State.ERROR, s.state());
        assertFalse("the poster is back under the message", s.hidesPoster());
        s.onBuffering(true);
        assertEquals(State.ERROR, s.state());
        s.tryAgain();
        assertEquals("the retry waits for a first frame", State.POSTER, s.state());
        s.onFirstFrame();
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void aNewVideoBringsThePosterBack() {
        VideoStage s = playingVideo();
        s.setItem(true, false, "plex:2");
        assertEquals(State.POSTER, s.state());
        s.onFirstFrame();
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void theSameItemAgainKeepsItsState() {
        VideoStage s = playingVideo();
        s.setItem(true, false, "plex:1");
        s.setItem(true, false, "plex:1");
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void anErrorClearsWithANewItem() {
        VideoStage s = playingVideo();
        s.onError();
        s.setItem(true, false, "plex:2");
        assertEquals(State.POSTER, s.state());
    }

    @Test public void leavingVideoForMusicHides() {
        VideoStage s = playingVideo();
        s.setItem(false, false, "mp3:1");
        assertEquals(State.HIDDEN, s.state());
        assertFalse(s.wantsSurface());
    }

    @Test public void aReattachedSurfaceWaitsForAFrameAgain() {
        VideoStage s = playingVideo();
        s.surfaceAttached(1000);
        assertEquals(State.POSTER, s.state());
        s.onFirstFrame();
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void aMissedFirstFrameEventDoesNotLeaveThePosterUpForever() {
        VideoStage s = playingVideo();
        s.surfaceAttached(1000);
        s.onTick(true, true, 2000);
        assertEquals("too soon", State.POSTER, s.state());
        s.onTick(false, true, 1000 + VideoStage.ASSUME_FRAME_MS);
        assertEquals("not playing", State.POSTER, s.state());
        s.onTick(true, false, 1000 + VideoStage.ASSUME_FRAME_MS);
        assertEquals("no picture size yet", State.POSTER, s.state());
        s.onTick(true, true, 1000 + VideoStage.ASSUME_FRAME_MS);
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void aNewItemsPosterCountsFromItsFirstTick() {
        VideoStage s = new VideoStage();
        s.setItem(true, false, "plex:1");
        s.onTick(true, true, 5000);
        assertEquals(State.POSTER, s.state());
        s.onTick(true, true, 5000 + VideoStage.ASSUME_FRAME_MS);
        assertEquals(State.PLAYING, s.state());
    }

    @Test public void wantsASurfaceOnlyForAVideoHere() {
        VideoStage s = new VideoStage();
        assertFalse(s.wantsSurface());
        s.setItem(true, false, "plex:1");
        assertTrue(s.wantsSurface());
    }

    // ── the picture's shape ──────────────────────────────────────────────────

    @Test public void unknownSizeIsSixteenByNine() {
        assertEquals(16f / 9f, VideoStage.aspect(0, 0, 1f), 0.001f);
        assertEquals(16f / 9f, VideoStage.aspect(640, 0, 1f), 0.001f);
    }

    @Test public void theSizeGivesItsShape() {
        assertEquals(640f / 360f, VideoStage.aspect(640, 360, 1f), 0.001f);
        assertEquals(4f / 3f, VideoStage.aspect(640, 480, 1f), 0.001f);
        assertEquals(9f / 16f, VideoStage.aspect(360, 640, 1f), 0.001f);
    }

    @Test public void nonSquarePixelsStretchTheShape() {
        assertEquals(720f / 576f * (16f / 15f), VideoStage.aspect(720, 576, 16f / 15f), 0.001f);
        assertEquals("a bad ratio counts as square", 2f, VideoStage.aspect(200, 100, 0f), 0.001f);
        assertEquals(2f, VideoStage.aspect(200, 100, Float.NaN), 0.001f);
    }

    @Test public void absurdShapesAreClamped() {
        assertEquals(VideoStage.MAX_ASPECT, VideoStage.aspect(2000, 100, 1f), 0.001f);
        assertEquals(VideoStage.MIN_ASPECT, VideoStage.aspect(100, 2000, 1f), 0.001f);
    }

    @Test public void theFrameRatioIsHeightOverWidth() {
        assertEquals(9f / 16f, VideoStage.frameRatio(640, 360, 1f), 0.001f);
        assertEquals(1f, VideoStage.frameRatio(100, 100, 1f), 0.001f);
    }

    @Test public void anErrorClearsWhenTheSameIdPlaysAgain() {
        for (int how = 0; how < 3; how++) {
            VideoStage s = new VideoStage();
            s.setItem(true, false, "plex:1");
            s.onFirstFrame();
            s.onError();
            assertEquals(VideoStage.State.ERROR, s.state());
            s.setItem(true, false, "plex:1");
            assertEquals("the same id on a render does not clear it", VideoStage.State.ERROR, s.state());
            if (how == 0) s.onPlaying();
            else if (how == 1) s.onReady();
            else s.onFirstFrame();
            assertNotEquals("how " + how, VideoStage.State.ERROR, s.state());
        }
    }

    @Test public void aNewTransitionWithTheSameIdStartsFromThePoster() {
        VideoStage s = new VideoStage();
        s.setItem(true, false, "plex:1");
        s.onFirstFrame();
        s.onError();
        s.onTransition();
        assertEquals(VideoStage.State.POSTER, s.state());
    }
}
