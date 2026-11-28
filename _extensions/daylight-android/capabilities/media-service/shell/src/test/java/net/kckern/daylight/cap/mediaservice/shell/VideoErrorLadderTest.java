package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import androidx.media3.common.PlaybackException;

import org.junit.Test;

public class VideoErrorLadderTest {
    private long now = 1_000_000L;
    private final VideoErrorLadder ladder = new VideoErrorLadder(() -> now);

    private static final int BAD_STATUS = PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS;

    /** The proxy answers 503 {reason: source-unreadable} with Retry-After while the backend repairs the file. */
    @Test public void aRefusedSourceIsWaitedForAndChecked() {
        VideoErrorLadder.Decision d = ladder.onError(BAD_STATUS, 503, 7_000);
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, d.action);
        assertEquals(7_000, d.delayMs);
        assertTrue("asked once", d.check);
        assertEquals("Fixing this video… · 0:00", d.notice);
        now += 7_000;
        VideoErrorLadder.Decision again = ladder.onError(BAD_STATUS, 503, 7_000);
        assertFalse("the check is made once per episode", again.check);
        assertEquals("Fixing this video… · 0:07", again.notice);
    }

    @Test public void aMissingRetryAfterIsFiveSeconds() {
        assertEquals(5_000, ladder.onError(BAD_STATUS, 503, 0).delayMs);
    }

    /** What the emulator saw: the proxy's own 502 when it cannot reach Plex. */
    @Test public void aBadGatewayIsTheSameAsARefusal() {
        for (int status : new int[] { 502, 503, 504 }) {
            VideoErrorLadder l = new VideoErrorLadder(() -> now);
            assertEquals("status " + status, VideoErrorLadder.Action.WAIT_RETRY, l.onError(BAD_STATUS, status, -1).action);
        }
    }

    @Test public void aRetryAfterIsCappedSoTheWaitCannotRunAway() {
        assertEquals(30_000, ladder.onError(BAD_STATUS, 503, 600_000).delayMs);
    }

    @Test public void aDecoderErrorRetriesOnceWithSoftwareDecoders() {
        VideoErrorLadder.Decision d = ladder.onError(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, -1, -1);
        assertEquals(VideoErrorLadder.Action.RETRY_SOFTWARE, d.action);
        assertTrue(d.software);
        VideoErrorLadder.Decision second = ladder.onError(PlaybackException.ERROR_CODE_DECODING_FAILED, -1, -1);
        assertNotEquals("software is tried once", VideoErrorLadder.Action.RETRY_SOFTWARE, second.action);
    }

    @Test public void aStreamErrorIsRetriedSoon() {
        VideoErrorLadder.Decision d = ladder.onError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, -1, -1);
        assertEquals(VideoErrorLadder.Action.RETRY_NOW, d.action);
        assertEquals(2_000, d.delayMs);
        assertEquals("a retry is the ladder working: the stage says so", "Fixing this video\u2026 \u00b7 0:00", d.notice);
    }

    @Test public void anErrorThatRetryingCannotFixGivesUpAtOnce() {
        assertEquals(VideoErrorLadder.Action.GIVE_UP, ladder.onError(BAD_STATUS, 404, -1).action);
        assertEquals(VideoErrorLadder.Action.GIVE_UP, new VideoErrorLadder(() -> now).onError(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED, -1, -1).action);
    }

    @Test public void itNeverLoopsThreeTriesThenTheErrorWithTryAgain() {
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, ladder.onError(BAD_STATUS, 503, 1_000).action);
        now += 1_000;
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, ladder.onError(BAD_STATUS, 503, 1_000).action);
        now += 1_000;
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, ladder.onError(BAD_STATUS, 503, 1_000).action);
        now += 1_000;
        VideoErrorLadder.Decision last = ladder.onError(BAD_STATUS, 503, 1_000);
        assertEquals(VideoErrorLadder.Action.GIVE_UP, last.action);
        assertEquals("", last.notice);
        assertFalse(ladder.healing());
    }

    @Test public void theBudgetIs90Seconds() {
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, ladder.onError(BAD_STATUS, 503, 30_000).action);
        now += 91_000;
        assertEquals(VideoErrorLadder.Action.GIVE_UP, ladder.onError(BAD_STATUS, 503, 30_000).action);
    }

    @Test public void thirtySecondsOfStablePlayStartsItOver() {
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onPlaying();
        assertFalse("playing ends the wait", ladder.healing());
        now += 31_000;
        VideoErrorLadder.Decision d = ladder.onError(BAD_STATUS, 503, 1_000);
        assertEquals(VideoErrorLadder.Action.WAIT_RETRY, d.action);
        assertTrue("a new episode checks again", d.check);
    }

    @Test public void aBriefPlayDoesNotResetTheCount() {
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onPlaying();
        now += 5_000;
        assertEquals(VideoErrorLadder.Action.GIVE_UP, ladder.onError(BAD_STATUS, 503, 1_000).action);
    }

    @Test public void pausingDoesNotCountAsStablePlay() {
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.onPlaying();
        now += 20_000;
        ladder.onNotPlaying();
        now += 20_000;
        ladder.onPlaying();
        now += 5_000;
        assertFalse(ladder.onError(BAD_STATUS, 503, 1_000).check);
    }

    @Test public void aNewItemStartsFresh() {
        ladder.onError(BAD_STATUS, 503, 1_000);
        ladder.reset();
        assertFalse(ladder.healing());
        assertEquals("", ladder.notice());
        assertTrue(ladder.onError(BAD_STATUS, 503, 1_000).check);
    }

    @Test public void theRetryAfterHeaderIsReadInSecondsOrNotAtAll() {
        assertEquals(10_000, VideoErrorLadder.retryAfterMs(java.util.Collections.singletonMap("retry-after", java.util.Collections.singletonList("10"))));
        assertEquals(5_000, VideoErrorLadder.retryAfterMs(java.util.Collections.singletonMap("Retry-After", java.util.Collections.singletonList(" 5 "))));
        assertEquals(-1, VideoErrorLadder.retryAfterMs(java.util.Collections.singletonMap("Retry-After", java.util.Collections.singletonList("Wed, 21 Oct 2026 07:28:00 GMT"))));
        assertEquals(-1, VideoErrorLadder.retryAfterMs(null));
        assertEquals(-1, VideoErrorLadder.retryAfterMs(java.util.Collections.<String, java.util.List<String>>emptyMap()));
    }

    @Test public void theElapsedTimeIsAClock() {
        assertEquals("0:00", VideoErrorLadder.clock(0));
        assertEquals("1:05", VideoErrorLadder.clock(65_000));
        assertEquals("12:00", VideoErrorLadder.clock(720_000));
    }
}
