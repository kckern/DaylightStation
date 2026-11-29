package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** The "HD" upgrading mark (share-upgrade-indicator spec, requirement 6) and the picture's inset on this phone. */
public class ShareUpgradeTest {
    private static final ShareRef JOB = ShareRef.of("s0123456789ab", null, -1);
    private static final ShareRef ITEM = ShareRef.of(null, "pl-1a2b3c4d", 2);

    private static JSONObject job(String json) throws Exception {
        return new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(json));
    }

    private static final String STREAMING = "{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"backgroundFetch\":\"running\",\"progress\":0.42}";

    @Test public void aQuickstartStreamingWhileItsFileDownloadsShowsTheMarkWithItsPercent() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        assertTrue(u.mayAsk(0));
        assertEquals(ShareUpgrade.Event.SHOWN, u.onReply(job(STREAMING), 100));
        assertTrue(u.showing());
        assertTrue("this phone's own picture is inset", u.inset());
        assertEquals(42, u.percent());
        assertEquals("HD 42%", u.words());
        assertEquals("Getting the HD version, 42 percent", u.description());
        assertFalse("asked again in 3 s", u.mayAsk(2_000));
        assertTrue(u.mayAsk(3_100));
        assertEquals(ShareUpgrade.Event.NONE, u.onReply(job(STREAMING.replace("0.42", "0.6")), 3_200));
        assertEquals(60, u.percent());
    }

    // ── mirroring a screen: its session's currentItem.share.upgrade, nothing polled ──

    private static ShareRef screenShare(String upgrade) throws Exception {
        return ShareRef.parse(new JSONObject("{\"jobId\":\"s0123456789ab\"" + (upgrade == null ? "" : ",\"upgrade\":" + upgrade) + "}"));
    }

    @Test public void aScreensMarkIsExactlyWhatItsSessionSays() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        ShareRef s = screenShare("{\"progress\":0.42}");
        u.watch(s, false, 0);
        assertFalse("a screen is never polled", u.mayAsk(0));
        assertEquals(ShareUpgrade.Event.SHOWN, u.onScreen(s, 0));
        assertTrue(u.showing());
        assertFalse("a screen's picture is not this phone's to inset", u.inset());
        assertEquals("HD 42%", u.words());
        assertEquals(ShareUpgrade.Event.NONE, u.onScreen(screenShare("{\"progress\":null}"), 1_000));
        assertEquals("HD", u.words());
        assertEquals(ShareUpgrade.Event.CLEARED, u.onScreen(screenShare(null), 53_000));
        assertEquals("screen-swapped", u.clearReason());
        assertEquals(53_000, u.shownForMs());
    }

    @Test public void aScreenThatSaysNoUpgradeShowsNoMark() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        ShareRef s = screenShare(null);
        u.watch(s, false, 0);
        assertEquals(ShareUpgrade.Event.NONE, u.onScreen(s, 0));
        assertFalse(u.showing());
        assertFalse(s.upgrade);
        assertEquals(ShareUpgrade.Event.NONE, u.onScreen(null, 0));
    }

    @Test public void anotherItemsUpgradeIsNotThisOnes() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(screenShare(null), false, 0);
        ShareRef other = ShareRef.parse(new JSONObject("{\"jobId\":\"s999999999999\",\"upgrade\":{\"progress\":0.1}}"));
        assertEquals(ShareUpgrade.Event.NONE, u.onScreen(other, 0));
        assertFalse(u.showing());
    }

    @Test public void theScreensUpgradeRidesTheItemsExtras() {
        ShareRef s = ShareRef.of("s0123456789ab", null, -1).withUpgrade(true, 0.3f);
        assertTrue(s.upgrade);
        assertEquals(0.3f, s.upgradeProgress, 0.001f);
        assertEquals(-1f, ShareRef.of("s0123456789ab", null, -1).withUpgrade(true, -1f).upgradeProgress, 0f);
        assertFalse(ShareRef.of("s0123456789ab", null, -1).withUpgrade(false, 0.3f).upgrade);
    }

    @Test public void thisPhonesOwnShareIsInsetAndSwapsThenClears() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        assertEquals(ShareUpgrade.Event.SHOWN, u.onReply(job(STREAMING), 0));
        assertTrue(u.inset());
        assertEquals(ShareUpgrade.Event.SWAP, u.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":true}"), 50_000));
        assertTrue("the inset covers the reload's cut", u.showing());
        assertFalse(u.mayAsk(60_000));
        assertEquals("the swap's reload keeps the same item", ShareUpgrade.Event.NONE, u.watch(ShareRef.ofLegacy("p:share:s0123456789ab"), true, 50_100));
        assertEquals(ShareUpgrade.Event.CLEARED, u.swapped(50_600));
        assertFalse(u.inset());
        assertEquals("file-ready", u.clearReason());
        assertEquals(ShareUpgrade.Event.NONE, u.swapped(51_000));
    }

    @Test public void noMarkWhenTheFileWasReadyBeforePlayback() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        assertEquals(ShareUpgrade.Event.NONE, u.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":true}"), 0));
        assertFalse(u.showing());
        assertFalse(u.mayAsk(10_000));
    }

    @Test public void noMarkForADownloadFirstShareOrAStreamAfterAFailedFetch() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        assertEquals("still fetching before playback: asked again", ShareUpgrade.Event.NONE, u.onReply(job("{\"state\":\"downloading\",\"progress\":0.3}"), 0));
        assertTrue(u.mayAsk(3_000));
        assertEquals(ShareUpgrade.Event.NONE, u.onReply(job("{\"state\":\"ready\"}"), 3_000));
        assertFalse(u.showing());
        assertFalse(u.mayAsk(9_000));
        ShareUpgrade s = new ShareUpgrade();
        s.watch(JOB, true, 0);
        s.onReply(job("{\"state\":\"streaming\",\"quickstart\":false}"), 0);
        assertFalse(s.showing());
        assertFalse(s.mayAsk(9_000));
    }

    @Test public void noMarkWhenTheStreamIsAsTallAsTheFile() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        u.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"streamHeight\":1080,\"fileHeight\":1080}"), 0);
        assertFalse(u.showing());
        ShareUpgrade unknown = new ShareUpgrade();
        unknown.watch(JOB, true, 0);
        assertEquals("unknown heights: it swaps", ShareUpgrade.Event.SHOWN,
                unknown.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"streamHeight\":null,\"fileHeight\":null}"), 0));
    }

    @Test public void aFetchThatFailsForGoodClearsTheMarkAndShowsNoFailure() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        u.onReply(job(STREAMING), 0);
        assertEquals(ShareUpgrade.Event.CLEARED, u.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"backgroundFetch\":\"failed\"}"), 20_000));
        assertEquals("fetch-failed", u.clearReason());
        assertFalse(u.inset());
        ShareUpgrade c = new ShareUpgrade();
        c.watch(JOB, true, 0);
        c.onReply(job(STREAMING), 0);
        assertEquals(ShareUpgrade.Event.CLEARED, c.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"backgroundFetch\":\"cancelled\"}"), 1_000));
        assertEquals("fetch-cancelled", c.clearReason());
    }

    @Test public void movingToOtherContentClearsTheMark() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        u.onReply(job(STREAMING), 0);
        assertEquals(ShareUpgrade.Event.CLEARED, u.watch(null, false, 5_000));
        assertEquals("moved", u.clearReason());
        assertFalse(u.mayAsk(10_000));
    }

    @Test public void aScreensPlaylistItemMirrorsItsScreenThisPhonesIsNotMarked() throws Exception {
        ShareUpgrade screen = new ShareUpgrade();
        ShareRef item = ShareRef.of(null, "pl-1a2b3c4d", 2).withUpgrade(true, 0.2f);
        screen.watch(item, false, 0);
        assertEquals(ShareUpgrade.Event.SHOWN, screen.onScreen(item, 0));
        ShareRef next = ShareRef.of(null, "pl-1a2b3c4d", 3);
        assertEquals("a Next is another item", ShareUpgrade.Event.CLEARED, screen.watch(next, false, 9_000));
        assertEquals("moved", screen.clearReason());
        ShareUpgrade phone = new ShareUpgrade();
        phone.watch(ITEM, true, 0);
        assertFalse("the phone never swaps a playlist item", phone.mayAsk(0));
        assertEquals(ShareUpgrade.Event.NONE, phone.onScreen(ITEM.withUpgrade(true, 0.5f), 0));
    }

    @Test public void anUnknownProgressIsAnIndeterminateBar() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        u.onReply(job("{\"state\":\"streaming\",\"quickstart\":true,\"fileReady\":false,\"progress\":null}"), 0);
        assertTrue(u.showing());
        assertEquals(-1, u.percent());
        assertEquals("HD", u.words());
    }

    @Test public void aRateLimitPausesTheAsksAndAnErrorKeepsTheMark() throws Exception {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(JOB, true, 0);
        u.onReply(job(STREAMING), 0);
        u.onReply(new JSONObject().put("ok", true).put("result", "limited").put("retryAfterMs", 30_000), 3_000);
        assertFalse(u.mayAsk(20_000));
        assertTrue(u.mayAsk(33_000));
        assertEquals(ShareUpgrade.Event.NONE, u.onReply(null, 33_000));
        assertTrue("home silent: the mark stays", u.showing());
        assertEquals(ShareUpgrade.Event.CLEARED, u.onReply(new JSONObject().put("ok", true).put("result", "gone"), 40_000));
        assertEquals("gone", u.clearReason());
    }

    @Test public void theKeyNamesTheItemForTheLogs() {
        ShareUpgrade u = new ShareUpgrade();
        u.watch(ShareRef.of(null, "pl-1a2b3c4d", 0), false, 0);
        assertFalse(u.mayAsk(0));
        assertEquals("pl-1a2b3c4d:0", u.key());
        u.watch(JOB, true, 0);
        assertEquals("s0123456789ab", u.key());
    }

    // ── the inset's geometry ────────────────────────────────────────────────

    @Test public void theInsetIsSixPercentASideAndTheWiderMarginIsUnderThePicture() {
        int w = 1080, h = 608;
        assertEquals(65, UpgradeInset.sideMargin(w));
        float freed = (1 - UpgradeInset.SCALE) * h;
        float top = freed / 2 + UpgradeInset.translationY(h, true);
        assertEquals(freed * UpgradeInset.TOP_SHARE, top, 0.5f);
        assertEquals(Math.round(freed * (1 - UpgradeInset.TOP_SHARE)), UpgradeInset.bottomMargin(h));
        assertTrue(UpgradeInset.bottomMargin(h) > top);
        assertEquals(0f, UpgradeInset.translationY(h, false), 0f);
        assertEquals(0f, UpgradeInset.translationY(0, true), 0f);
        assertEquals(300, UpgradeInset.EXPAND_MS);
    }

    // ── refused playlist items ──────────────────────────────────────────────

    @Test public void refusedPlaylistItemsAreKnownByEitherId() throws Exception {
        ShareUnavailable.clearForTests();
        ShareUnavailable.note(job("{\"state\":\"ready\",\"unavailable\":[\"youtube:bbb\",\"share:pl-1a2b3c4d:1\"]}"));
        assertTrue(ShareUnavailable.has("youtube:bbb"));
        assertTrue(ShareUnavailable.has("share:pl-1a2b3c4d:1"));
        assertTrue(ShareUnavailable.has("p:share:pl-1a2b3c4d:1|c:share:pl-1a2b3c4d"));
        assertFalse(ShareUnavailable.has("youtube:aaa"));
        assertFalse(ShareUnavailable.has(null));
        ShareUnavailable.note(null);
        ShareUnavailable.note(new JSONObject().put("ok", true).put("result", "gone"));
        assertTrue(ShareUnavailable.has("youtube:bbb"));
        ShareUnavailable.clearForTests();
    }
}
