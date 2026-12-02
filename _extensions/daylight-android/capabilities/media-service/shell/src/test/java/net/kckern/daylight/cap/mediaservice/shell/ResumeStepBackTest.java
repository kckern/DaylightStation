package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** A start from home's resume position steps back by the time away (readalong spec 5.9), once. */
public class ResumeStepBackTest {
    private static final long HOUR = 3_600_000L;
    private static final long NOW = 1_800_000_000_000L;

    @Test public void stepsBackByTheSameTableAsAPause() {
        assertEquals("a day away: 30 s", 210_000, ResumeStepBack.startMs(240_000, true, false, NOW - 24 * HOUR, NOW));
        assertEquals("10 minutes away: 20 s", 220_000, ResumeStepBack.startMs(240_000, true, false, NOW - 600_000, NOW));
        assertEquals("2 minutes away: 10 s", 230_000, ResumeStepBack.startMs(240_000, true, false, NOW - 120_000, NOW));
        assertEquals("30 s away: 3 s", 237_000, ResumeStepBack.startMs(240_000, true, false, NOW - 30_000, NOW));
        assertEquals("5 s away: none", 240_000, ResumeStepBack.startMs(240_000, true, false, NOW - 5_000, NOW));
        for (long away : new long[] { 5_000, 30_000, 120_000, 600_000, 24 * HOUR }) {
            assertEquals(240_000 - LongForm.resumeRewindMs(away), ResumeStepBack.startMs(240_000, true, false, NOW - away, NOW));
        }
    }

    @Test public void aVideoStepsBackAsItsPauseDoesAtMostFiveSeconds() {
        assertEquals(235_000, ResumeStepBack.startMs(240_000, false, true, NOW - 24 * HOUR, NOW));
        assertEquals(237_000, ResumeStepBack.startMs(240_000, false, true, NOW - 30_000, NOW));
        for (long away : new long[] { 5_000, 30_000, 120_000, 24 * HOUR }) {
            assertEquals(240_000 - LongForm.resumeRewindMs(away, true), ResumeStepBack.startMs(240_000, false, true, NOW - away, NOW));
        }
    }

    @Test public void neverBelowZero() {
        assertEquals(0, ResumeStepBack.startMs(12_000, true, false, NOW - 24 * HOUR, NOW));
    }

    @Test public void unchangedWithoutAPlaceATimeOrALongItem() {
        assertEquals("no place: the beginning", 0, ResumeStepBack.startMs(0, true, false, NOW - 24 * HOUR, NOW));
        assertEquals("no time known", 240_000, ResumeStepBack.startMs(240_000, true, false, 0, NOW));
        assertEquals("music", 240_000, ResumeStepBack.startMs(240_000, false, false, NOW - 24 * HOUR, NOW));
        assertEquals("a time in the future (clocks apart)", 240_000, ResumeStepBack.startMs(240_000, true, false, NOW + 60_000, NOW));
    }

    @Test public void theLedgerKnowsEachItemsLastStepBack() {
        ResumeStepBack.Ledger l = new ResumeStepBack.Ledger();
        assertFalse(l.remoteSince("talk:a", 100));
        l.remote("talk:a", 1_000);
        assertTrue("a pause before the start that stepped back from home's place is that start's", l.remoteSince("talk:a", 900));
        assertTrue(l.remoteSince("talk:a", 1_000));
        assertFalse("a pause after it is a new one", l.remoteSince("talk:a", 1_100));
        assertFalse("another item", l.remoteSince("talk:b", 900));
        assertFalse("no pause", l.remoteSince("talk:a", 0));
        assertFalse(l.remoteSince(null, 900));
    }

    @Test public void aStartAnswerStepsBackItsStartTrackOnceAndSaysSo() throws Exception {
        long heard = NOW - 24 * HOUR;
        TrackAnswer r = TrackAnswer.parse("{\"ok\":true,\"startIndex\":1,\"startPositionMs\":240000,\"tracks\":["
                + "{\"id\":\"readalong:scripture/bom/sebom/1\",\"url\":\"https://h/1\",\"longForm\":true},"
                + "{\"id\":\"readalong:scripture/bom/sebom/2\",\"url\":\"https://h/2\",\"longForm\":true,\"lastPlayedAtMs\":" + heard + "}]}");
        assertEquals(heard, r.tracks.get(1).lastPlayedAtMs);
        assertEquals(0, r.tracks.get(0).lastPlayedAtMs);
        ResumeStepBack.Ledger l = new ResumeStepBack.Ledger();
        assertEquals(210_000, ResumeStepBack.start(r, l, NOW, 7_000));
        assertTrue("recorded, so the session's own step back is not added", l.remoteSince("readalong:scripture/bom/sebom/2", 6_000));
    }

    @Test public void aVideoStartAnswerStepsBackAtMostFiveSeconds() throws Exception {
        TrackAnswer r = TrackAnswer.parse("{\"ok\":true,\"startPositionMs\":240000,\"tracks\":["
                + "{\"id\":\"plex:9\",\"url\":\"https://h/9\",\"video\":true,\"lastPlayedAtMs\":" + (NOW - 24 * HOUR) + "}]}");
        assertEquals(235_000, ResumeStepBack.start(r, new ResumeStepBack.Ledger(), NOW, 7_000));
    }

    /** A kept book whose place home won (its recent row's lastPlayedAt, A16): the payload's answer steps back. */
    @Test public void aKeptItemWithHomesPlaceStepsBackFromHomesRow() throws Exception {
        long heard = java.time.OffsetDateTime.parse("2026-11-26T21:15:00-08:00").toInstant().toEpochMilli();
        TrackAnswer r = TrackAnswer.parse("{\"ok\":true,\"startIndex\":0,\"startPositionMs\":900000,\"selectionResolved\":true,\"tracks\":["
                + "{\"id\":\"plex:501\",\"url\":\"https://h/1\",\"longForm\":true,\"lastPlayedAtMs\":" + heard + "},"
                + "{\"id\":\"plex:502\",\"url\":\"https://h/2\",\"longForm\":true}]}");
        assertEquals("a day away: 30 s back", 870_000, ResumeStepBack.start(r, new ResumeStepBack.Ledger(), heard + 24 * HOUR, 7_000));
    }

    @Test public void aStartAnswerWithoutATimeIsAsBefore() throws Exception {
        TrackAnswer r = TrackAnswer.parse("{\"ok\":true,\"startIndex\":0,\"startPositionMs\":240000,\"tracks\":["
                + "{\"id\":\"plex:1\",\"url\":\"https://h/1\",\"longForm\":true}]}");
        ResumeStepBack.Ledger l = new ResumeStepBack.Ledger();
        assertEquals(240_000, ResumeStepBack.start(r, l, NOW, 7_000));
        assertFalse(l.remoteSince("plex:1", 6_000));
        TrackAnswer none = TrackAnswer.parse("{\"ok\":true,\"tracks\":[{\"id\":\"plex:1\",\"url\":\"https://h/1\",\"longForm\":true,"
                + "\"lastPlayedAtMs\":" + (NOW - HOUR) + "}]}");
        assertEquals("no place: the beginning, unchanged", 0, ResumeStepBack.start(none, l, NOW, 7_000));
        assertEquals("a negative time is none", 0, TrackAnswer.parse("{\"ok\":true,\"tracks\":[{\"id\":\"plex:1\",\"url\":\"https://h/1\","
                + "\"lastPlayedAtMs\":-5}]}").tracks.get(0).lastPlayedAtMs);
    }

    @Test public void theItemCarriesItsLastPlayedTimeForTheResumeLine() throws Exception {
        TrackAnswer r = TrackAnswer.parse("{\"ok\":true,\"tracks\":[{\"id\":\"talk:ldsgc/x/1\",\"url\":\"https://h/1\",\"longForm\":true,"
                + "\"lastPlayedAtMs\":" + NOW + "}]}");
        assertEquals(NOW, NodeItems.extrasOf(r.tracks.get(0)).get(NodeItems.EXTRA_LAST_PLAYED_AT));
        TrackAnswer without = TrackAnswer.parse("{\"ok\":true,\"tracks\":[{\"id\":\"talk:ldsgc/x/1\",\"url\":\"https://h/1\"}]}");
        assertFalse(NodeItems.extrasOf(without.tracks.get(0)).containsKey(NodeItems.EXTRA_LAST_PLAYED_AT));
    }
}
