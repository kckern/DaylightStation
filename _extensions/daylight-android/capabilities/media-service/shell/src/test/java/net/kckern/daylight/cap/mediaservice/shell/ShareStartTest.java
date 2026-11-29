package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ShareStartTest {
    @Test public void aValidHandOffIsRead() {
        ShareStart s = ShareStart.of("s0123456789ab", "phone", " A clip ", "https://x.example/t.jpg", "A channel", 95);
        assertEquals("s0123456789ab", s.jobId);
        assertEquals("share:s0123456789ab", s.contentId());
        assertEquals("p:share:s0123456789ab", s.mediaId());
        assertEquals("phone becomes this phone's id", "local", s.target);
        assertTrue(s.onThisPhone());
        assertEquals("A clip", s.title);
        assertEquals(95, s.durationSec);
    }

    @Test public void aScreenTargetKeepsItsId() {
        ShareStart s = ShareStart.of("s0123456789ab", "screen-a", null, null, null, 0);
        assertEquals("screen-a", s.target);
        assertFalse(s.onThisPhone());
        assertEquals("a video with no known title still has one to show", "Shared video", s.title);
        assertEquals("", s.art);
        assertEquals("", s.channel);
        assertEquals(0, s.durationSec);
    }

    @Test public void forgedOrBrokenIdsAreRefused() {
        for (String job : new String[] { null, "", "../x", "S0123456789ab", "s0123456789a", "s0123456789abc", "s0123456789zz", "plex:1", "s0123456789ab/../x" }) {
            assertNull(String.valueOf(job), ShareStart.of(job, "phone", "t", "", "", 0));
        }
        for (String target : new String[] { null, "", "a/b", "../x", "Office", "-x", "local", "a b" }) {
            assertNull(String.valueOf(target), ShareStart.of("s0123456789ab", target, "t", "", "", 0));
        }
    }

    @Test public void onlyAnHttpsCoverIsKept() {
        assertEquals("", ShareStart.of("s0123456789ab", "phone", "t", "javascript:alert(1)", "", 0).art);
        assertEquals("", ShareStart.of("s0123456789ab", "phone", "t", "file:///x", "", 0).art);
        assertEquals("plain http is not loaded", "", ShareStart.of("s0123456789ab", "phone", "t", "http://x.example/a.jpg", "", 0).art);
        assertEquals("https://x.example/a.jpg", ShareStart.of("s0123456789ab", "phone", "t", "https://x.example/a.jpg", "", 0).art);
    }

    @Test public void longTextAndOddDurationsAreCut() {
        StringBuilder long300 = new StringBuilder();
        for (int i = 0; i < 300; i++) long300.append('a');
        assertEquals(200, ShareStart.of("s0123456789ab", "phone", long300.toString(), "", "", 0).title.length());
        assertEquals(0, ShareStart.of("s0123456789ab", "phone", "t", "", "", -5).durationSec);
        assertEquals(0, ShareStart.of("s0123456789ab", "phone", "t", "", "", 10_000_000).durationSec);
    }

    @Test public void aRetryReplyWithoutATargetKeepsTheRunsOwn() {
        assertEquals("screen-a", ShareStart.targetOr("", "screen-a"));
        assertEquals("screen-a", ShareStart.targetOr(null, "screen-a"));
        assertEquals("screen-a", ShareStart.targetOr("a/b", "screen-a"));
        assertEquals("local", ShareStart.targetOr("phone", "screen-a"));
        assertEquals("screen-b", ShareStart.targetOr("screen-b", "local"));
    }
}
