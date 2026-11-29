package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class OverlayTimerTest {
    @Test public void hiddenUntilATapBringsItBack() {
        OverlayTimer t = new OverlayTimer();
        assertFalse(t.shown());
        t.tap(0);
        assertTrue(t.shown());
        t.tap(100);
        assertFalse("a second tap hides it", t.shown());
    }

    @Test public void hidesThreeSecondsAfterTheLastTouchWhilePlaying() {
        OverlayTimer t = new OverlayTimer();
        t.tap(0);
        assertFalse(t.due(2999, true, false, false, false));
        assertTrue(t.due(3000, true, false, false, false));
        t.touch(2000);
        assertFalse(t.due(4999, true, false, false, false));
        assertTrue(t.due(5000, true, false, false, false));
    }

    @Test public void neverWhilePausedSeekingASheetOpenOrTalkBack() {
        OverlayTimer t = new OverlayTimer();
        t.tap(0);
        assertFalse("paused", t.due(9000, false, false, false, false));
        assertFalse("seeking", t.due(9000, true, true, false, false));
        assertFalse("sheet open", t.due(9000, true, false, true, false));
        assertFalse("TalkBack", t.due(9000, true, false, false, true));
    }

    @Test public void startsShownWhenAskedAndHideClosesIt() {
        OverlayTimer t = new OverlayTimer();
        t.show(0);
        assertTrue(t.shown());
        t.hide();
        assertFalse(t.shown());
        assertFalse("nothing is due when nothing shows", t.due(99999, true, false, false, false));
    }
}
