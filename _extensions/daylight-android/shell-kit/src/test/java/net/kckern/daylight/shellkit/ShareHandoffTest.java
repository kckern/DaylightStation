package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Map;

public class ShareHandoffTest {
    @Test public void carriesEverythingThePreviewHad() {
        Map<String, Object> extras = ShareHandoff.extras("s0123456789ab", "screen-a", "A talk", "https://img.example/t.jpg", "A channel", 754);
        assertEquals("s0123456789ab", extras.get(ShareHandoff.EXTRA_SHARE_JOB));
        assertEquals("screen-a", extras.get(ShareHandoff.EXTRA_SHARE_TARGET));
        assertEquals("A talk", extras.get(ShareHandoff.EXTRA_SHARE_TITLE));
        assertEquals("https://img.example/t.jpg", extras.get(ShareHandoff.EXTRA_SHARE_ART));
        assertEquals("A channel", extras.get(ShareHandoff.EXTRA_SHARE_CHANNEL));
        assertEquals(Integer.valueOf(754), extras.get(ShareHandoff.EXTRA_SHARE_DURATION_SEC));
        assertEquals(6, extras.size());
    }

    @Test public void worksWithNoneOfThePreviewFields() {
        Map<String, Object> extras = ShareHandoff.extras("s0123456789ab", "phone", null, "  ", null, -1);
        assertEquals(2, extras.size());
        assertEquals("phone", extras.get(ShareHandoff.EXTRA_SHARE_TARGET));
        assertFalse(extras.containsKey(ShareHandoff.EXTRA_SHARE_DURATION_SEC));
    }

    @Test public void noJobOrNoTargetIsNoHandoff() {
        assertNull(ShareHandoff.extras(null, "screen-a", "t", null, null, 1));
        assertNull(ShareHandoff.extras("", "screen-a", "t", null, null, 1));
        assertNull(ShareHandoff.extras("s0123456789ab", " ", "t", null, null, 1));
    }

    @Test public void aJobIdThatIsNotOursIsRefused() {
        assertNull(ShareHandoff.extras("../etc", "screen-a", null, null, null, 0));
        assertNull(ShareHandoff.extras("s0123456789ab", "Screen A", null, null, null, 0));
    }

    @Test public void carriesTheSharesOwnContentIdAndNeverALegacyOne() {
        Map<String, Object> extras = ShareHandoff.extras("s0123456789ab", "screen-a", null, null, null, 0, "youtube:qr0f6t2UbOo");
        assertEquals("youtube:qr0f6t2UbOo", extras.get(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        assertEquals("youtube:list/PLabc", ShareHandoff.extras("pl-1a2b3c4d", "screen-a", null, null, null, 0, "youtube:list/PLabc")
                .get(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        assertFalse(ShareHandoff.extras("s0123456789ab", "screen-a", null, null, null, 0, "share:s0123456789ab")
                .containsKey(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        assertFalse(ShareHandoff.extras("s0123456789ab", "screen-a", null, null, null, 0, "javascript:alert(1)")
                .containsKey(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        assertFalse("an older server names none", ShareHandoff.extras("s0123456789ab", "screen-a", null, null, null, 0)
                .containsKey(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        assertTrue(ShareHandoff.EXTRA_SHARE_CONTENT_ID.startsWith("net.kckern.daylight."));
    }

    @Test public void theExtrasAreNamespaced() {
        assertTrue(ShareHandoff.EXTRA_SHARE_JOB.startsWith("net.kckern.daylight."));
        assertEquals("net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity", ShareHandoff.NOW_PLAYING);
    }
}
