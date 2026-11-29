package net.kckern.daylight.cap.mediaservice.shell;

import net.kckern.daylight.shellkit.WindowClass;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class NowPlayingPanesTest {
    @Test public void twoPanesOnlyFromExpandedUpAndOnlyForTheCoverStage() {
        assertFalse(NowPlayingPanes.twoPane(WindowClass.COMPACT, true));
        assertFalse(NowPlayingPanes.twoPane(WindowClass.MEDIUM, true));   // the game tablet in portrait
        assertTrue(NowPlayingPanes.twoPane(WindowClass.EXPANDED, true));  // a phone in landscape
        assertTrue(NowPlayingPanes.twoPane(WindowClass.LARGE, true));     // the game tablet in landscape
        assertFalse(NowPlayingPanes.twoPane(WindowClass.LARGE, false));   // fullscreen video, the small window
    }

    @Test public void oneColumnIsCentredAtTheReadableWidthWithTheClassMargins() {
        assertEquals(16, NowPlayingPanes.sideDp(411, WindowClass.COMPACT, false));
        assertEquals(40, NowPlayingPanes.sideDp(800, WindowClass.MEDIUM, false));   // (800 - 720) / 2
        assertEquals(24, NowPlayingPanes.sideDp(700, WindowClass.MEDIUM, false));
    }

    @Test public void twoPanesKeepTheMarginUntilThePageIsAtItsWidest() {
        assertEquals(24, NowPlayingPanes.sideDp(1280, WindowClass.LARGE, true));
        assertEquals(80, NowPlayingPanes.sideDp(1600, WindowClass.XLARGE, true));   // (1600 - 1440) / 2
    }

    @Test public void theSupportingPaneIsAColumnWide() {
        assertEquals(360, NowPlayingPanes.supportingDp(800));
        assertEquals(400, NowPlayingPanes.supportingDp(1000));
        assertEquals(480, NowPlayingPanes.supportingDp(1232));
    }

    @Test public void withADeckBesideTheQueueThereIsNoStrip() {
        QueueChrome wide = QueueChrome.of(true, true);
        assertTrue(wide.deck);
        assertFalse(wide.strip);
        QueueChrome narrow = QueueChrome.of(true, false);
        assertFalse(narrow.deck);
        assertTrue(narrow.strip);
        assertTrue(QueueChrome.of(false, true).deck);
    }
}
