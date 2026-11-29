package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class DoubleTapSeekTest {
    @Test public void sidesAreTheOuterThirds() {
        assertEquals(-1, DoubleTapSeek.side(100, 2400));
        assertEquals(1, DoubleTapSeek.side(2300, 2400));
        assertEquals(0, DoubleTapSeek.side(1200, 2400));
    }

    @Test public void repeatedDoubleTapsOnOneSideAddUp() {
        DoubleTapSeek d = new DoubleTapSeek();
        assertEquals(10_000, d.tap(0, 1));
        assertEquals(20_000, d.tap(400, 1));
        assertEquals(30_000, d.tap(900, 1));
        assertEquals("+30 s", d.label());
    }

    @Test public void aPauseOrTheOtherSideStartsOver() {
        DoubleTapSeek d = new DoubleTapSeek();
        d.tap(0, 1);
        assertEquals("a long pause", 10_000, d.tap(5000, 1));
        assertEquals("the other side", -10_000, d.tap(5200, -1));
        assertEquals("-10 s", d.label());
    }

    @Test public void theMiddleDoesNothing() {
        DoubleTapSeek d = new DoubleTapSeek();
        assertEquals(0, d.tap(0, 0));
    }

    @Test public void theTargetIsClampedToTheVideo() {
        assertEquals(0, DoubleTapSeek.target(5_000, -30_000, 600_000));
        assertEquals(600_000, DoubleTapSeek.target(595_000, 30_000, 600_000));
        assertEquals(75_000, DoubleTapSeek.target(55_000, 20_000, 600_000));
        assertEquals("unknown length: no top", 85_000, DoubleTapSeek.target(55_000, 30_000, -1));
    }
}
