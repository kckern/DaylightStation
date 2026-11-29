package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class FullscreenPillTest {
    @Test public void whileTheLadderWorksThePillSaysSoEvenIfTheStageIsInError() {
        assertEquals("no clock that could freeze", "Fixing this video\u2026", FullscreenPill.text("Fixing this video\u2026 \u00b7 0:07", true, ""));
    }

    @Test public void onlyAfterTheLadderGivesUpDoesItSayCouldntPlay() {
        assertEquals(FullscreenPill.FAILED, FullscreenPill.text("", true, "Starting\u2026"));
    }

    @Test public void otherwiseItIsTheStatusLine() {
        assertEquals("Seeking to 1:20\u2026", FullscreenPill.text("", false, "Seeking to 1:20\u2026"));
        assertEquals("", FullscreenPill.text(null, false, null));
    }

    @Test public void aDecoderSwapIsTheLadderWorkingAndAGiveUpIsNot() {
        long[] now = { 0 };
        VideoErrorLadder l = new VideoErrorLadder(() -> now[0]);
        VideoErrorLadder.Decision d = l.onError(androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FAILED, -1, 0);
        assertEquals(VideoErrorLadder.Action.RETRY_SOFTWARE, d.action);
        assertTrue(l.healing());
        assertFalse("the pill has words while it works", FullscreenPill.text(l.notice(), true, "").equals(FullscreenPill.FAILED));
        now[0] += 1000;
        l.onError(androidx.media3.common.PlaybackException.ERROR_CODE_FAILED_RUNTIME_CHECK, -1, 0);
        assertFalse(l.healing());
        assertEquals(FullscreenPill.FAILED, FullscreenPill.text(l.notice(), true, ""));
    }

    @Test public void theStageNoticeLosesItsClockToo() {
        assertEquals("Fixing this video\u2026", FullscreenPill.withoutClock("Fixing this video\u2026 \u00b7 0:07"));
        assertEquals("Fixing this video\u2026", FullscreenPill.withoutClock("Fixing this video\u2026"));
        assertEquals("", FullscreenPill.withoutClock(null));
        assertEquals("", FullscreenPill.withoutClock(""));
    }
}
