package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import net.kckern.daylight.cap.mediaservice.shell.PreloadMeter.Ready;

public class PreloadMeterTest {
    @Test public void aTapIsMeasuredFromTheTapToSound() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("b", false, Ready.WHOLE, true, 1150);
        PreloadMeter.Record r = m.playing("b", 1210);
        assertEquals(210, r.ms);
        assertEquals("next", r.how);
        assertTrue(r.hit());
        assertTrue(r.cover);
        assertEquals(1, r.hits);
        assertEquals(1, r.count);
    }

    @Test public void aNaturalChangeIsMeasuredFromTheChange() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("c", true, Ready.START, false, 90_000);
        PreloadMeter.Record r = m.playing("c", 90_040);
        assertEquals("auto", r.how);
        assertEquals(40, r.ms);
    }

    @Test public void anOldTapIsNotTheCause() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 1000);
        m.transition("x", false, Ready.MISS, false, 1000 + PreloadMeter.TAP_WINDOW_MS + 1);
        assertEquals("other", m.playing("x", 6000).how);
    }

    @Test public void theHitRateCountsEveryMeasuredChange() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", true, Ready.WHOLE, true, 0);
        m.playing("a", 10);
        m.transition("b", true, Ready.MISS, false, 100);
        PreloadMeter.Record r = m.playing("b", 900);
        assertFalse(r.hit());
        assertEquals(1, r.hits);
        assertEquals(2, r.count);
        m.transition("c", true, Ready.KEPT, true, 1000);
        assertEquals(2, m.playing("c", 1001).hits);
    }

    @Test public void soundForAnotherItemOrTwiceIsNotCounted() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", true, Ready.WHOLE, true, 0);
        assertNull(m.playing("b", 10));
        assertNotNull(m.playing("a", 20));
        // A pause and play again of the same item is not a second transition.
        assertNull(m.playing("a", 5000));
        assertEquals(1, m.count());
    }

    @Test public void quickNextsMeasureOnlyTheItemThatSounded() {
        PreloadMeter m = new PreloadMeter();
        m.tap("next", 0);
        m.transition("b", false, Ready.WHOLE, true, 100);
        m.tap("next", 120);
        m.transition("c", false, Ready.WHOLE, true, 200);
        assertNull(m.playing("b", 210));
        PreloadMeter.Record r = m.playing("c", 300);
        assertEquals(180, r.ms);
        assertEquals(1, r.count);
    }

    @Test public void aLongWaitIsNotCounted() {
        PreloadMeter m = new PreloadMeter();
        m.transition("a", true, Ready.MISS, false, 0);
        assertNull(m.playing("a", PreloadMeter.GIVE_UP_MS + 1));
        assertEquals(0, m.count());
    }
}
