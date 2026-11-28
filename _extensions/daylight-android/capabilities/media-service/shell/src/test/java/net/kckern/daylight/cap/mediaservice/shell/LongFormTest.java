package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.assertEquals;

import java.util.HashMap;
import java.util.Map;

import org.junit.Test;

/** The long-form rules after audiobookshelf: speed per collection, never on music; resume rewind; fade. */
public class LongFormTest {
    private static final class Memory implements LongForm.SpeedMemory {
        final Map<String, Float> m = new HashMap<>();
        @Override public float get(String key, float fallback) { return m.getOrDefault(key, fallback); }
        @Override public void put(String key, float speed) { m.put(key, speed); }
    }

    @Test public void musicIsNeverSpedUp() {
        Memory mem = new Memory();
        LongForm.remember("album:a book", 1.5f, mem);
        assertEquals(1f, LongForm.speedFor(false, "album:a book", mem), 0);
        assertEquals(1f, LongForm.speedFor(false, "", mem), 0);
    }

    @Test public void aSpeedIsRememberedPerCollectionAndBecomesTheDefault() {
        Memory mem = new Memory();
        assertEquals("nothing chosen yet", 1f, LongForm.speedFor(true, "list:talks", mem), 0);
        LongForm.remember("list:talks", 1.5f, mem);
        LongForm.remember("album:a novel", 1.1f, mem);
        assertEquals(1.5f, LongForm.speedFor(true, "list:talks", mem), 0);
        assertEquals(1.1f, LongForm.speedFor(true, "album:a novel", mem), 0);
        assertEquals("a new collection starts at the latest choice", 1.1f, LongForm.speedFor(true, "album:new course", mem), 0);
        assertEquals(1.1f, LongForm.speedFor(true, "", mem), 0);
    }

    @Test public void collectionKeys() {
        assertEquals("list:abc", LongForm.speedKey("abc", "Some Album"));
        assertEquals("album:some album", LongForm.speedKey("", " Some Album "));
        assertEquals("", LongForm.speedKey(null, null));
    }

    @Test public void speedsAreClampedAndLabelled() {
        assertEquals(3f, LongForm.clampSpeed(9f), 0);
        assertEquals(0.5f, LongForm.clampSpeed(0.1f), 0);
        assertEquals(1f, LongForm.clampSpeed(Float.NaN), 0);
        assertEquals("1×", LongForm.speedLabel(1f));
        assertEquals("1.2×", LongForm.speedLabel(1.2f));
        assertEquals("1.25×", LongForm.speedLabel(1.25f));
    }

    @Test public void resumeStepsBackMoreTheLongerThePause() {
        assertEquals(0, LongForm.resumeRewindMs(5_000));
        assertEquals(3_000, LongForm.resumeRewindMs(30_000));
        assertEquals(10_000, LongForm.resumeRewindMs(4 * 60_000));
        assertEquals(20_000, LongForm.resumeRewindMs(20 * 60_000));
        assertEquals(30_000, LongForm.resumeRewindMs(5 * 3_600_000L));
    }

    @Test public void timeLeftIsCountedAtTheSpeed() {
        assertEquals(60_000, LongForm.remainingAtSpeed(0, 90_000, 1.5f));
        assertEquals("−1:00", TrackDetail.TimeDisplay.REMAINING.right(0, 90_000, 1.5f));
        assertEquals("1:30", TrackDetail.TimeDisplay.TOTAL.right(0, 90_000, 1.5f));
    }

    @Test public void theSleepFadeIsTheLastMinuteDownToATenth() {
        assertEquals(1f, LongForm.fadeVolume(120_000), 0);
        assertEquals(1f, LongForm.fadeVolume(60_000), 0);
        assertEquals(0.55f, LongForm.fadeVolume(30_000), 0.001);
        assertEquals(0.1f, LongForm.fadeVolume(0), 0.001);
    }

    @Test public void loudTracksComeDownAndNothingIsBoosted() {
        assertEquals(0.6f, LongForm.levelFor(-4.43), 0.01);
        assertEquals(1f, LongForm.levelFor(3.0), 0);
        assertEquals(1f, LongForm.levelFor(Double.NaN), 0);
        assertEquals(0.1f, LongForm.levelFor(-60), 0);
    }

    @Test public void fineScrubZoomsLongItemsToAWindowAroundTheFinger() {
        long book = 5 * 3_600_000L;
        assertEquals(FineScrub.MAX_WINDOW_MS, FineScrub.windowMs(book));
        assertEquals("a song is not zoomed", 0, FineScrub.windowMs(4 * 60_000));
        float[] w = FineScrub.window(book, 0.5f);
        assertEquals(10 * 60_000f / book, w[1] - w[0], 1e-6);
        assertEquals(0.5f, (w[0] + w[1]) / 2, 1e-6);
        assertEquals("the left edge of the bar is the window's start", w[0], FineScrub.map(0f, w), 1e-6);
        float[] start = FineScrub.window(book, 0.001f);
        assertEquals("kept inside the item", 0f, start[0], 0);
        float[] end = FineScrub.window(book, 0.999f);
        assertEquals(1f, end[1], 1e-6);
    }

    @Test public void aVideoKeepsItsOwnSpeedAndNeverTakesTheAudiobookDefault() {
        Memory mem = new Memory();
        LongForm.remember("list:talks", 1.5f, mem);
        assertEquals("not the audiobook default", 1f, LongForm.speedForVideo("video:show", mem), 0);
        LongForm.rememberVideo("video:show", 1.25f, mem);
        assertEquals(1.25f, LongForm.speedForVideo("video:show", mem), 0);
        assertEquals("another show", 1f, LongForm.speedForVideo("video:other", mem), 0);
        assertEquals("the audiobook default is untouched", 1.5f, LongForm.speedFor(true, "list:new", mem), 0);
    }

    @Test public void aVideoStepsBackNoMoreThanFiveSeconds() {
        assertEquals(0, LongForm.resumeRewindMs(5_000, true));
        assertEquals(3_000, LongForm.resumeRewindMs(30_000, true));
        assertEquals(LongForm.VIDEO_REWIND_MAX_MS, LongForm.resumeRewindMs(4 * 60_000, true));
        assertEquals(5_000, LongForm.resumeRewindMs(4 * 3_600_000L, true));
        assertEquals("audio keeps its table", 30_000, LongForm.resumeRewindMs(4 * 3_600_000L, false));
        assertEquals(10_000, LongForm.resumeRewindMs(4 * 60_000, false));
    }
}
