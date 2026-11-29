package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ShareAnswersTest {
    @Test public void aPreviewAnswerIsRead() {
        ShareAnswers.Preview p = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"provider\":\"youtube\",\"title\":\"A talk\",\"channel\":\"A channel\","
                + "\"thumbnail\":\"https://img.example/t.jpg\",\"durationSec\":754}}");
        assertEquals("A talk", p.title);
        assertEquals("A channel", p.channel);
        assertEquals("https://img.example/t.jpg", p.thumbnail);
        assertEquals(754, p.durationSec);
    }

    @Test public void noPreviewIsNull() {
        assertNull(ShareAnswers.preview("{\"ok\":true,\"preview\":null}"));
        assertNull(ShareAnswers.preview("{\"ok\":true}"));
        assertNull(ShareAnswers.preview("{\"ok\":false,\"error\":\"account_unavailable\"}"));
        assertNull(ShareAnswers.preview("nope"));
        assertNull(ShareAnswers.preview(null));
    }

    @Test public void aPreviewWithMissingFieldsKeepsWhatItHas() {
        ShareAnswers.Preview p = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"thumbnail\":\"https://img.example/t.jpg\"}}");
        assertNull(p.title);
        assertNull(p.channel);
        assertEquals(-1, p.durationSec);
    }

    @Test public void aSentShareCarriesItsJob() {
        ShareAnswers.Send a = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"duplicate\":false,"
                + "\"share\":{\"kind\":\"video\",\"provider\":\"youtube\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\"}}");
        assertEquals(ShareAnswers.Kind.SENT, a.kind);
        assertEquals("s0123456789ab", a.jobId);
        assertEquals("screen-a", a.target);
        assertNull("an older server names no own id", a.contentId);
    }

    @Test public void aSentShareCarriesItsOwnContentId() {
        ShareAnswers.Send a = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"duplicate\":false,"
                + "\"share\":{\"kind\":\"video\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\",\"canonicalContentId\":\"youtube:qr0f6t2UbOo\"}}");
        assertEquals("youtube:qr0f6t2UbOo", a.contentId);
        ShareAnswers.Send pl = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\","
                + "\"share\":{\"kind\":\"playlist\",\"playlistId\":\"pl-1a2b3c4d\",\"target\":\"screen-a\",\"canonicalContentId\":\"youtube:list/PLx\"}}");
        assertEquals("pl-1a2b3c4d", pl.jobId);
        assertEquals("youtube:list/PLx", pl.contentId);
        ShareAnswers.Send legacy = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\","
                + "\"share\":{\"kind\":\"video\",\"jobId\":\"s0123456789ab\",\"target\":\"screen-a\",\"canonicalContentId\":\"share:s0123456789ab\"}}");
        assertNull(legacy.contentId);
        ShareAnswers.Send noJob = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\","
                + "\"share\":{\"kind\":\"video\",\"jobId\":\"../x\",\"target\":\"screen-a\",\"canonicalContentId\":\"youtube:abc\"}}");
        assertNull("no job, nothing to follow", noJob.contentId);
    }

    @Test public void aSentShareWithNoSummaryHasNoJob() {
        ShareAnswers.Send a = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"duplicate\":true,\"share\":null}");
        assertEquals(ShareAnswers.Kind.SENT, a.kind);
        assertNull(a.jobId);
    }

    @Test public void queuedRefusedAndFailedAreTold() {
        assertEquals(ShareAnswers.Kind.QUEUED, ShareAnswers.send("{\"ok\":true,\"state\":\"queued\"}").kind);
        ShareAnswers.Send refused = ShareAnswers.send("{\"ok\":false,\"state\":\"refused\",\"reason\":\"stale\"}");
        assertEquals(ShareAnswers.Kind.REFUSED, refused.kind);
        assertEquals("stale", refused.reason);
        ShareAnswers.Send failed = ShareAnswers.send("{\"ok\":false,\"state\":\"failed\",\"reason\":\"phone_unsupported\"}");
        assertEquals(ShareAnswers.Kind.FAILED, failed.kind);
        assertEquals("phone_unsupported", failed.reason);
    }

    @Test public void anythingElseIsUnknownBecauseTheRequestMayHaveGone() {
        for (String junk : new String[] { null, "", "nope", "{\"ok\":false,\"error\":\"account_unavailable\"}", "{\"ok\":true}",
                "{\"ok\":true,\"state\":\"surprise\"}", "{\"ok\":false,\"state\":\"refused\"}" }) {
            ShareAnswers.Send a = ShareAnswers.send(junk);
            assertEquals(junk, ShareAnswers.Kind.UNKNOWN, a.kind);
        }
    }

    @Test public void aJobIdThatIsNotOursIsDropped() {
        ShareAnswers.Send a = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"share\":{\"jobId\":\"../x\",\"target\":\"screen-a\"}}");
        assertEquals(ShareAnswers.Kind.SENT, a.kind);
        assertNull(a.jobId);
    }

    /** A send that timed out may already be playing: not "queued", the checking line is used. */
    @Test public void anUnclearSendIsUnknownSoTheDraftIsCheckedNotClaimedQueued() {
        assertEquals(ShareAnswers.Kind.UNKNOWN, ShareAnswers.send("{\"ok\":true,\"state\":\"unclear\"}").kind);
        ShareAnswers.Send needs = ShareAnswers.send("{\"ok\":false,\"state\":\"failed\",\"reason\":\"needs_connection\"}");
        assertEquals(ShareAnswers.Kind.FAILED, needs.kind);
        assertEquals("needs_connection", needs.reason);
    }

    @Test public void aTextPreviewIsNotCastableAndNamesTheJournal() {
        ShareAnswers.Preview p = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"kind\":\"text\",\"castable\":false,\"title\":null,"
                + "\"destination\":{\"id\":\"journal\",\"label\":\"Journal\"}}}");
        assertNotNull(p);
        assertFalse(p.castable);
        assertEquals("journal", p.destinationId);
        assertEquals("Journal", p.destinationLabel);
        assertNull(p.title);
    }

    @Test public void aVideoPreviewIsCastableWhenTheBackendSaysNothingElse() {
        assertTrue(ShareAnswers.preview("{\"ok\":true,\"preview\":{\"title\":\"A\"}}").castable);
        assertFalse("kind text alone says it", ShareAnswers.preview("{\"ok\":true,\"preview\":{\"kind\":\"text\"}}").castable);
    }

    @Test public void aJournalSendAndANotCastableRefusalAreRead() {
        ShareAnswers.Send saved = ShareAnswers.send("{\"ok\":true,\"kind\":\"journal\"}");
        assertEquals(ShareAnswers.Kind.SENT, saved.kind);
        assertEquals("journal", saved.target);
        ShareAnswers.Send no = ShareAnswers.send("{\"ok\":false,\"failure\":\"not-castable\"}");
        assertEquals(ShareAnswers.Kind.REFUSED, no.kind);
        assertEquals("not_castable", no.reason);
    }

    @Test public void aPlaylistPreviewAndAVideoInAPlaylistAreRead() {
        ShareAnswers.Preview pl = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"kind\":\"playlist\",\"provider\":\"youtube\",\"title\":\"Piano\","
                + "\"count\":50,\"capped\":true,\"note\":\"Playing the first 50\"}}");
        assertEquals("playlist", pl.kind);
        assertEquals(50, pl.count);
        assertTrue(pl.capped);
        assertEquals("Playing the first 50", pl.note);
        ShareAnswers.Preview video = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"title\":\"One\",\"playlist\":{\"id\":\"PL1\",\"title\":\"Piano\",\"count\":24,\"capped\":false}}}");
        assertNull(video.kind);
        assertEquals(24, video.playlistCount);
        assertEquals("Piano", video.playlistTitle);
        ShareAnswers.Preview gone = ShareAnswers.preview("{\"ok\":true,\"preview\":{\"kind\":\"playlist\",\"failure\":\"playlist-unavailable\",\"message\":\"Private\"}}");
        assertEquals("playlist-unavailable", gone.failure);
    }

    @Test public void aPlaylistSendAnswerHandsOffThePlaylistId() {
        ShareAnswers.Send sent = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"share\":{\"kind\":\"playlist\",\"provider\":\"youtube\",\"target\":\"office\","
                + "\"playlistId\":\"pl-1a2b3c4d\",\"contentId\":\"share:pl-1a2b3c4d\",\"count\":24,\"total\":30,\"capped\":false}}");
        assertEquals(ShareAnswers.Kind.SENT, sent.kind);
        assertEquals("pl-1a2b3c4d", sent.jobId);
        assertEquals("office", sent.target);
        ShareAnswers.Send bad = ShareAnswers.send("{\"ok\":true,\"state\":\"sent\",\"share\":{\"kind\":\"playlist\",\"target\":\"office\",\"playlistId\":\"nope\"}}");
        assertEquals(ShareAnswers.Kind.SENT, bad.kind);
        assertNull(bad.jobId);
    }
}
