package net.kckern.daylight.cap.mediaservice.shell;

import static net.kckern.daylight.cap.mediaservice.shell.VideoLifecycle.Leave.*;
import static org.junit.Assert.*;

import org.junit.Test;

public class VideoLifecycleTest {
    private static final String[] SETTINGS = { "pip", "pause", "audio" };

    @Test public void everyCombinationIsDecided() {
        for (String s : SETTINGS) for (boolean playing : new boolean[] { false, true })
            for (boolean video : new boolean[] { false, true }) for (boolean pipOk : new boolean[] { false, true }) {
                VideoLifecycle.Leave got = VideoLifecycle.onLeave(s, playing, video, pipOk);
                if (!video || !playing) {
                    assertEquals(s + " playing=" + playing + " video=" + video, NONE, got);
                    continue;
                }
                switch (s) {
                    case "pip": assertEquals(pipOk ? PIP : PAUSE, got); break;
                    case "pause": assertEquals(PAUSE, got); break;
                    default: assertEquals(KEEP_AUDIO, got);
                }
            }
    }

    @Test public void aPausedVideoOrMusicIsLeftAlone() {
        assertEquals(NONE, VideoLifecycle.onLeave("pip", false, true, true));
        assertEquals(NONE, VideoLifecycle.onLeave("pip", true, false, true));
        assertEquals(NONE, VideoLifecycle.onLeave("pause", true, false, true));
        assertEquals(NONE, VideoLifecycle.onLeave("audio", true, false, true));
    }

    @Test public void pipFallsBackToPauseWhenThePhoneWillNotDoIt() {
        assertEquals(PAUSE, VideoLifecycle.onLeave("pip", true, true, false));
    }

    @Test public void theSettingDefaultsToPipAndIsForgiving() {
        assertEquals("pip", VideoLifecycle.setting(null));
        assertEquals("pip", VideoLifecycle.setting(""));
        assertEquals("pip", VideoLifecycle.setting("floating"));
        assertEquals("pause", VideoLifecycle.setting(" Pause "));
        assertEquals("audio", VideoLifecycle.setting("AUDIO"));
        assertEquals(PIP, VideoLifecycle.onLeave("nonsense", true, true, true));
        assertEquals(PIP, VideoLifecycle.onLeave(null, true, true, true));
    }

    @Test public void theScreenStaysOnOnlyForAVideoPlayingInFrontOrInAPipWindow() {
        assertTrue(VideoLifecycle.keepsScreenOn(true, true, true));
        assertFalse("a paused video lets the screen sleep", VideoLifecycle.keepsScreenOn(false, true, true));
        assertFalse("music", VideoLifecycle.keepsScreenOn(true, false, true));
        assertFalse("not in front and no PiP window: gone", VideoLifecycle.keepsScreenOn(true, true, false));
    }

    @Test public void aClosedPipWindowPausesTheVideo() {
        // stopped while in PiP and not resumed: the person swiped the window away
        assertTrue(VideoLifecycle.pausesOnPipClosed(true, true, false));
        assertFalse("tapped to expand: resumed", VideoLifecycle.pausesOnPipClosed(true, true, true));
        assertFalse("not in pip", VideoLifecycle.pausesOnPipClosed(false, true, false));
        assertFalse("not a video", VideoLifecycle.pausesOnPipClosed(true, false, false));
    }

    @Test public void pauseAlsoPausesWhenTheScreenGoesAwayWithoutPip() {
        // screen lock, an incoming call: the activity stops, not in the small window
        assertTrue(VideoLifecycle.pausesOnStop("pause", true, true, false));
        assertFalse(VideoLifecycle.pausesOnStop("pause", true, true, true));
        assertFalse(VideoLifecycle.pausesOnStop("pause", false, true, false));
        assertFalse(VideoLifecycle.pausesOnStop("pause", true, false, false));
        assertFalse("pip: the sound goes on", VideoLifecycle.pausesOnStop("pip", true, true, false));
        assertFalse("audio: the sound goes on", VideoLifecycle.pausesOnStop("audio", true, true, false));
        assertFalse("an unset setting is pip", VideoLifecycle.pausesOnStop("", true, true, false));
    }

    /** The window stays only for a video that is playing, paused, buffering or being repaired. */
    @Test public void thePipWindowGoesWhenPlaybackStopsEndsOrIsNoLongerAVideo() {
        int idle = androidx.media3.common.Player.STATE_IDLE, ready = androidx.media3.common.Player.STATE_READY,
                buffering = androidx.media3.common.Player.STATE_BUFFERING, ended = androidx.media3.common.Player.STATE_ENDED;
        assertTrue(VideoLifecycle.keepsPip(true, ready, false, false));
        assertTrue("paused is still a window", VideoLifecycle.keepsPip(true, ready, false, false));
        assertTrue(VideoLifecycle.keepsPip(true, buffering, false, false));
        assertFalse("stopped (MEDIA_STOP leaves the queue idle)", VideoLifecycle.keepsPip(true, idle, false, false));
        assertFalse("ended", VideoLifecycle.keepsPip(true, ended, false, false));
        assertFalse("the item is not a video any more", VideoLifecycle.keepsPip(false, ready, false, false));
        assertTrue("an error being repaired keeps its window", VideoLifecycle.keepsPip(true, idle, true, true));
        assertTrue("an error shown with Try again too", VideoLifecycle.keepsPip(true, idle, true, false));
    }

    /** Reopening the app while the window floats expands it (the window is replaced by the full screen), never leaves it over the pages. */
    @Test public void aReopenWhileInTheWindowLeavesTheWindowAndKeepsThePlayback() {
        assertTrue(VideoLifecycle.reopenLeavesPip(true));
        assertFalse(VideoLifecycle.reopenLeavesPip(false));
    }
}
