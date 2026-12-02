package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

/** Following a share by the screen session's currentItem.share and the video's own id (share.md, "Shares play the video's own id"). */
public class ShareMatchTest {
    private static final String JOB = "s0123456789ab";

    private static ShareRef share(String json) throws Exception { return ShareRef.parse(new JSONObject(json)); }

    // ── ShareRef: the session's currentItem.share ────────────────────────────

    @Test public void aSingleSharesMetadataIsItsJob() throws Exception {
        ShareRef s = share("{\"jobId\":\"" + JOB + "\",\"playlist\":null,\"origin\":{\"kind\":\"share\"}}");
        assertEquals(JOB, s.jobId);
        assertFalse(s.playlist());
        assertEquals(JOB, s.statusId());
        assertEquals(-1f, s.progress, 0f);
    }

    @Test public void aPlaylistItemsMetadataIsItsPlaylistAndPlace() throws Exception {
        ShareRef s = share("{\"jobId\":null,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":3},\"state\":\"downloading\",\"progress\":0.4}");
        assertEquals("", s.jobId);
        assertEquals("pl-1a2b3c4d", s.playlistId);
        assertEquals(3, s.index);
        assertEquals("pl-1a2b3c4d", s.statusId());
        assertEquals("pl-1a2b3c4d:3", s.key());
        assertEquals("downloading", s.state);
        assertEquals(0.4f, s.progress, 0.001f);
    }

    @Test public void aMalformedShareIsNoShare() throws Exception {
        assertNull(ShareRef.parse(null));
        assertNull(share("{}"));
        assertNull(share("{\"jobId\":\"../x\"}"));
        assertNull(share("{\"jobId\":null,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":-1}}"));
        assertNull(share("{\"jobId\":null,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":1.5}}"));
        assertNull(share("{\"jobId\":null,\"playlist\":{\"id\":\"PL-x\",\"index\":1}}"));
        assertEquals("a progress out of range is none", -1f, share("{\"jobId\":\"" + JOB + "\",\"progress\":7}").progress, 0f);
    }

    @Test public void aLegacyIdNamesItsShare() {
        assertEquals(JOB, ShareRef.ofLegacy("share:" + JOB).jobId);
        assertEquals(JOB, ShareRef.ofLegacy("p:share:" + JOB).jobId);
        ShareRef item = ShareRef.ofLegacy("p:share:pl-1a2b3c4d:2|c:share:pl-1a2b3c4d");
        assertEquals("pl-1a2b3c4d", item.playlistId);
        assertEquals(2, item.index);
        assertNull(ShareRef.ofLegacy("youtube:abc"));
        assertNull(ShareRef.ofLegacy("share:pl-1a2b3c4d"));
        assertNull(ShareRef.ofLegacy(null));
    }

    // ── ShareMatch: is this the share? ──────────────────────────────────────

    @Test public void aSingleShareLandsAsTheVideosOwnIdWithItsJob() throws Exception {
        ShareMatch m = ShareMatch.of(JOB, "youtube:qr0f6t2UbOo");
        assertTrue(m.holds("youtube:qr0f6t2UbOo", share("{\"jobId\":\"" + JOB + "\"}")));
    }

    @Test public void theSameVideoFromAMenuIsNeverTheShare() throws Exception {
        ShareMatch m = ShareMatch.of(JOB, "youtube:qr0f6t2UbOo");
        assertFalse("no share metadata", m.holds("youtube:qr0f6t2UbOo", null));
        assertFalse("another share of it", m.holds("youtube:qr0f6t2UbOo", share("{\"jobId\":\"s999999999999\"}")));
        assertFalse("another video under this share's metadata", m.holds("youtube:other", share("{\"jobId\":\"" + JOB + "\"}")));
    }

    @Test public void beforeItsOwnIdIsKnownTheJobAloneSays() throws Exception {
        ShareMatch m = ShareMatch.of(JOB, "");
        assertTrue(m.holds("youtube:anything", share("{\"jobId\":\"" + JOB + "\"}")));
        assertFalse(m.holds("youtube:anything", null));
    }

    @Test public void theLegacyIdStillLands() {
        ShareMatch m = ShareMatch.of(JOB, "youtube:qr0f6t2UbOo");
        assertTrue("an older screen, and this phone's own player", m.holds("share:" + JOB, null));
        assertTrue(m.holds("p:share:" + JOB, null));
        assertFalse(m.holds("share:s999999999999", null));
        assertFalse(m.holds("", null));
        assertFalse(m.holds(null, null));
    }

    @Test public void aPlaylistLandsAsAnyOfItsItemsByItsShare() throws Exception {
        ShareMatch m = ShareMatch.of("pl-1a2b3c4d", "youtube:list/PLx");
        assertTrue(m.holds("youtube:aaa", share("{\"jobId\":null,\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":0}}")));
        assertTrue(m.holds("youtube:bbb", share("{\"jobId\":\"s000000000002\",\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":1}}")));
        assertFalse("another playlist's item", m.holds("youtube:aaa", share("{\"jobId\":null,\"playlist\":{\"id\":\"pl-ffffffff\",\"index\":0}}")));
        assertFalse(m.holds("youtube:aaa", null));
        assertTrue("legacy item", m.holds("share:pl-1a2b3c4d:2", null));
        assertTrue("legacy container", m.holds("share:pl-1a2b3c4d", null));
        assertFalse(m.holds("share:pl-ffffffff:2", null));
    }

    @Test public void aSingleShareIsNotAPlaylistItemWithTheSameJob() throws Exception {
        ShareMatch m = ShareMatch.of(JOB, "");
        assertFalse(m.holds("youtube:a", share("{\"jobId\":\"" + JOB + "\",\"playlist\":{\"id\":\"pl-1a2b3c4d\",\"index\":0}}")));
    }

    // A direct share (a Libby book) plays its parts under their own ids ("libby:loan/1/2/part/b"), each marked with
    // the job that brought it; the share's own id is the book ("libby:loan/1/2").
    @Test public void aDirectShareLandsAsAnyPartOfItsBookWithItsJob() throws Exception {
        ShareMatch m = ShareMatch.of(JOB, "libby:loan/1/2");
        ShareRef ours = share("{\"jobId\":\"" + JOB + "\"}");
        assertTrue(m.holds("libby:loan/1/2/part/b", ours));
        assertTrue(m.holds("libby:loan/1/2", ours));
        assertFalse("the same part from a menu", m.holds("libby:loan/1/2/part/b", null));
        assertFalse("another book whose id begins the same", m.holds("libby:loan/1/22/part/b", ours));
        assertFalse("another share's part", m.holds("libby:loan/1/2/part/b", share("{\"jobId\":\"s999999999999\"}")));
    }

    @Test public void theStartingFrameLandsOnADirectSharesPart() throws Exception {
        Starting s = Starting.share(NowPlayingActivity.LOCAL, 0, "p:share:" + JOB, "A book", "An author", "");
        s.shareMatch = ShareMatch.of(JOB, "libby:loan/1/2");
        assertTrue(s.landed("libby:loan/1/2/part/b", "", false, true, false, false, false, share("{\"jobId\":\"" + JOB + "\"}")));
        assertFalse("unmarked, it is not the share", s.landed("libby:loan/1/2/part/b", "", false, true, true, true, true, null));
    }

    // ── the Starting frame lands by it ──────────────────────────────────────

    @Test public void theStartingFrameLandsOnlyOnTheShare() throws Exception {
        Starting s = Starting.share("office", 0, "p:share:" + JOB, "A clip", "Chan", "");
        s.shareMatch = ShareMatch.of(JOB, "youtube:qr0f6t2UbOo");
        ShareRef ours = share("{\"jobId\":\"" + JOB + "\"}");
        assertTrue(s.landed("youtube:qr0f6t2UbOo", "", false, true, false, false, false, ours));
        assertFalse("the menu's play of the same video", s.landed("youtube:qr0f6t2UbOo", "", false, true, true, true, true, null));
        assertFalse("what played before", s.landed("plex:1", "", false, true, true, true, true, null));
        assertFalse("our own request", s.landed("p:share:" + JOB, "", true, true, true, true, true, null));
        assertTrue("an older screen's legacy id", s.landed("share:" + JOB, "", false, true, false, false, false, null));
    }

    @Test public void withNoMatchTheFrameKeepsTheLegacyRule() {
        Starting s = Starting.share("office", 0, "p:share:pl-1a2b3c4d", "A list", "", "");
        assertTrue(s.landed("share:pl-1a2b3c4d:0", "", false, true, false, false, false, null));
        assertFalse(s.landed("youtube:aaa", "", false, true, false, false, false, null));
    }

    // ── the run knows the share's own id ────────────────────────────────────

    @Test public void theRunTakesItsOwnIdFromTheHandOffElseTheStatus() throws Exception {
        ShareRun handed = new ShareRun(ShareStart.of(JOB, "office", "A clip", "", "", 0, "youtube:qr0f6t2UbOo"), 0);
        assertEquals("youtube:qr0f6t2UbOo", handed.canonicalId());
        ShareRun later = new ShareRun(ShareStart.of(JOB, "office", "A clip", "", "", 0, null), 0);
        assertEquals("", later.canonicalId());
        later.onReply(new JSONObject().put("ok", true).put("result", "ok")
                .put("job", new JSONObject("{\"state\":\"downloading\",\"canonicalContentId\":\"youtube:abc\"}")), 1_000);
        assertEquals("youtube:abc", later.canonicalId());
        assertTrue(later.holds("youtube:abc", ShareRef.of(JOB, null, -1)));
        assertFalse(later.holds("youtube:abc", null));
    }

    @Test public void aPlaylistRunTakesThePlaylistsOwnId() throws Exception {
        ShareRun run = new ShareRun(ShareStart.of("pl-1a2b3c4d", "office", "A list", "", "", 0), 0);
        run.onReply(new JSONObject().put("ok", true).put("result", "ok").put("job", new JSONObject(
                "{\"state\":\"downloading\",\"canonicalContentId\":\"youtube:aaa\",\"playlistContentId\":\"youtube:list/PLx\"}")), 1_000);
        assertEquals("youtube:list/PLx", run.canonicalId());
        assertTrue(run.holds("youtube:bbb", ShareRef.of(null, "pl-1a2b3c4d", 1)));
    }

    @Test public void aLegacyIdFromTheStatusIsNeverTakenAsItsOwn() throws Exception {
        ShareRun run = new ShareRun(ShareStart.of(JOB, "office", "A clip", "", "", 0, "share:" + JOB), 0);
        assertEquals("", run.canonicalId());
        run.onReply(new JSONObject().put("ok", true).put("result", "ok")
                .put("job", new JSONObject("{\"state\":\"downloading\",\"canonicalContentId\":null}")), 1_000);
        assertEquals("", run.canonicalId());
    }
}
