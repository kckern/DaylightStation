package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class TransportRowTest {
    @Test public void aVideoRowHasTenSecondStepsAndNextOnlyWhenThereIsOne() {
        TransportRow with = TransportRow.forVideo(true, false);
        assertTrue(with.next);
        assertEquals("Next", with.nextDescription);
        assertEquals(10_000, with.stepMs);
        TransportRow without = TransportRow.forVideo(false, false);
        assertFalse(without.next);
        assertEquals("Next, unavailable", without.nextDescription);
        assertEquals("Back 10 seconds", without.backDescription);
        assertEquals("Forward 10 seconds", without.forwardDescription);
        assertFalse("a screen's row follows the same rule", TransportRow.forVideo(false, true).next);
    }

    @Test public void aScreensQueueHasANextOnlyWhenSomethingFollowsTheCurrentItem() {
        assertTrue(TransportRow.hasNext(0, 2, "off"));
        assertFalse("a single-item queue (a share)", TransportRow.hasNext(0, 1, "off"));
        assertFalse("the last of several", TransportRow.hasNext(2, 3, "off"));
        assertTrue("repeat all wraps", TransportRow.hasNext(2, 3, "all"));
        assertFalse("repeat all of one item has nothing to go to", TransportRow.hasNext(0, 1, "all"));
        assertFalse("nothing playing", TransportRow.hasNext(-1, 0, "off"));
    }

    @Test public void previousGoesBackAnItemOnlyWithinTheFirstThreeSecondsAndWhenThereIsOne() {
        assertTrue(TransportRow.previousGoesToPreviousItem(1_000, true));
        assertFalse("restarts the item", TransportRow.previousGoesToPreviousItem(5_000, true));
        assertFalse("nothing before it: restarts", TransportRow.previousGoesToPreviousItem(1_000, false));
    }

    @Test public void theNotificationAdvertisesNextOnlyForAVideoThatHasOne() {
        assertTrue(TransportRow.advertisesNext(true, true));
        assertFalse(TransportRow.advertisesNext(true, false));
        assertTrue("music and the rest are as the player says", TransportRow.advertisesNext(false, false));
    }
}
