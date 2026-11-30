package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

/**
 * A screen's share upgrade reaches the phone's controller only as a compared metadata value (Media3 ignores extras),
 * so the mark clears at the screen's swap and its progress moves.
 */
public class ScreenUpgradeStampTest {
    private static final String JOB = "s7d4ae3b445c0";

    @Test public void noShareOrNoUpgradeIsNoStamp() {
        assertNull(ScreenPlayer.upgradeStamp(null));
        assertNull(ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1)));
        assertNull(ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1).withUpgrade(false, 0.5f)));
    }

    @Test public void theStampFollowsTheUpgradeSoEveryChangeIsAChange() {
        String unknown = ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1).withUpgrade(true, -1f));
        String half = ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1).withUpgrade(true, 0.5f));
        String almost = ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1).withUpgrade(true, 0.99f));
        assertEquals("hd:?", unknown);
        assertEquals("hd:50", half);
        assertEquals("hd:99", almost);
        assertNotEquals(half, almost);
        // The swap: the screen drops the upgrade, and the stamp goes with it.
        assertNotEquals(almost, ScreenPlayer.upgradeStamp(ShareRef.of(JOB, null, -1)));
    }
}
