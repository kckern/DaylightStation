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
}
