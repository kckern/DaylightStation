package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import net.kckern.daylight.cap.mediaservice.shell.PreloadMeter.Ready;

public class PreloadMeterTest {
    private static final long W = PreloadMeter.AUTO_WATCH_MS;

    @Test public void aTapIsMeasuredFromTheTapToSound() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("b", false, Ready.WHOLE, true, false, 1150);
        PreloadMeter.Record r = m.playing("b", 1210);
        assertEquals(210, r.ms);
        assertEquals("next", r.how);
        assertTrue(r.hit());
        assertTrue(r.cover);
        assertFalse(r.gapless);
        assertEquals(1, r.hits);
        assertEquals(1, r.count);
    }

    @Test public void aNaturalChangeStillPlayingIsGaplessOnceTheWatchPasses() {
        PreloadMeter m = new PreloadMeter();
        m.transition("c", true, Ready.WHOLE, true, true, 90_000);
        // isPlaying never turns false, so no playing() comes; the settle check records it.
        assertNull("not before the watch is over", m.settle("c", 90_000 + W - 1));
        PreloadMeter.Record r = m.settle("c", 90_000 + W);
        assertNotNull(r);
        assertTrue(r.auto());
        assertTrue(r.gapless);
        assertEquals(0, r.ms);
        assertEquals(1, r.count);
        assertEquals(1, r.hits);
        assertNull("recorded once", m.settle("c", 90_000 + 2 * W));
        assertNull(m.playing("c", 95_000));
        assertEquals(1, m.count());
    }

    @Test public void aNaturalChangeThatBuffersIsAGapMeasuredFromTheChange() {
        PreloadMeter m = new PreloadMeter();
        m.transition("c", true, Ready.START, true, true, 90_000);
        m.buffering(90_050);
        assertNull("a gap is not gapless", m.settle("c", 90_000 + W));
        PreloadMeter.Record r = m.playing("c", 90_420);
        assertEquals("auto", r.how);
        assertFalse(r.gapless);
        assertEquals(420, r.ms);
        assertTrue(r.hit());
    }

    @Test public void aNaturalChangeNotPlayingAtTheChangeIsMeasuredToSound() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("c", true, Ready.MISS, false, false, 90_000);
        assertNull(m.settle("c", 90_000 + W));
        PreloadMeter.Record r = m.playing("c", 90_340);
        assertEquals("auto", r.how);
        assertFalse(r.gapless);
        assertEquals(340, r.ms);
        assertFalse(r.hit());
    }

    @Test public void bufferingAfterTheWatchDoesNotUndoGapless() {
        PreloadMeter m = new PreloadMeter();
        m.transition("c", true, Ready.WHOLE, true, true, 0);
        m.buffering(W + 500);
        assertTrue(m.settle("c", W + 600).gapless);
    }

    @Test public void aWatchForAnItemLeftEndsWithNoRecord() {
        PreloadMeter m = new PreloadMeter();
        m.transition("c", true, Ready.WHOLE, true, true, 0);
        m.tap("next", 300);
        m.transition("d", false, Ready.WHOLE, true, true, 400);
        assertNull(m.settle("c", W));
        assertEquals(240, m.playing("d", 540).ms);
        assertEquals(1, m.count());
    }

    @Test public void aTappedChangeIsNeverGapless() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 0);
        m.transition("b", false, Ready.WHOLE, true, true, 160);
        assertNull(m.settle("b", 160 + W));
        assertEquals(170, m.playing("b", 170).ms);
    }

    @Test public void anOldTapIsNotTheCause() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("x", false, Ready.MISS, false, false, 1000 + PreloadMeter.TAP_WINDOW_MS + 1);
        assertEquals("other", m.playing("x", 6000).how);
    }

    @Test public void theHitRateCountsEveryMeasuredChange() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", false, Ready.WHOLE, true, false, 0);
        m.playing("a", 10);
        m.transition("b", true, Ready.MISS, false, false, 100);
        PreloadMeter.Record r = m.playing("b", 900);
        assertFalse(r.hit());
        assertEquals(1, r.hits);
        assertEquals(2, r.count);
        m.transition("c", true, Ready.KEPT, true, true, 1000);
        assertEquals(2, m.settle("c", 1000 + W).hits);
        assertEquals(3, m.count());
    }

    @Test public void soundForAnotherItemOrTwiceIsNotCounted() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", false, Ready.WHOLE, true, false, 0);
        assertNull(m.playing("b", 10));
        assertNotNull(m.playing("a", 20));
        // A pause and play again of the same item is not a second transition.
        assertNull(m.playing("a", 5000));
        assertEquals(1, m.count());
    }

    @Test public void quickNextsMeasureOnlyTheItemThatSounded() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 0);
        m.transition("b", false, Ready.WHOLE, true, false, 100);
        m.tap("next", 120);
        m.transition("c", false, Ready.WHOLE, true, false, 200);
        assertNull(m.playing("b", 210));
        PreloadMeter.Record r = m.playing("c", 300);
        assertEquals(180, r.ms);
        assertEquals(1, r.count);
    }

    @Test public void theLogLineSaysGaplessOrTheGap() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", true, Ready.WHOLE, true, true, 0);
        assertEquals("preload: auto hit (whole, cover ready), gapless; 1 of 1 hit", PreloadMeter.line(m.settle("a", W)));
        m.transition("b", true, Ready.MISS, false, false, 5000);
        assertEquals("preload: auto miss (miss, cover not ready), gap 340 ms; 1 of 2 hit", PreloadMeter.line(m.playing("b", 5340)));
        m.tap("next", 9000);
        m.transition("c", false, Ready.START, true, false, 9100);
        assertEquals("preload: next hit (start, cover ready), tap to sound 205 ms; 2 of 3 hit", PreloadMeter.line(m.playing("c", 9205)));
    }

    @Test public void aLongWaitIsNotCounted() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", false, Ready.MISS, false, false, 0);
        assertNull(m.playing("a", PreloadMeter.GIVE_UP_MS + 1));
        assertEquals(0, m.count());
    }
}
