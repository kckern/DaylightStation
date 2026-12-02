package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Kept automatically while you listen (spec §3.10): the trigger, what is kept, room, removal, words. */
public class AutoKeepRulesTest {
    private static final long MIN = 60_000L, DAY = AutoKeepRules.DAY_MS;

    // ── which items ──────────────────────────────────────────────────────────

    @Test public void aVideoIsNeverEligibleWhateverItsLengthOrList() {
        assertFalse("a 2-hour film", AutoKeepRules.eligible(true, "", 120 * MIN));
        assertFalse("a 30-second clip", AutoKeepRules.eligible(true, "", 30_000));
        assertFalse("a 40-minute episode from a list", AutoKeepRules.eligible(true, "shows", 40 * MIN));
        assertTrue("audio unchanged", AutoKeepRules.eligible(false, "", 40 * MIN));
    }

    @Test public void aBookOrATalkCountsAndMusicNever() {
        assertTrue("a book part of 40 min", AutoKeepRules.eligible(false, "", 40 * MIN));
        assertTrue("a talk from a list, 15 min", AutoKeepRules.eligible(false, "talks", 15 * MIN));
        assertFalse("a 4-minute song", AutoKeepRules.eligible(false, "", 4 * MIN));
        assertFalse("a song on a household list", AutoKeepRules.eligible(false, "fhe", 4 * MIN));
        assertFalse("a 12-minute track not from a list is not a book", AutoKeepRules.eligible(false, "", 12 * MIN));
        assertFalse("duration not known yet", AutoKeepRules.eligible(false, "talks", 0));
        assertTrue(AutoKeepRules.series("talks"));
        assertFalse(AutoKeepRules.series(""));
    }

    @Test public void listeningIsCountedPerBookOrList() {
        assertEquals("album:the hobbit", AutoKeepRules.itemKey("", " The Hobbit ", "plex:1"));
        assertEquals("album:a course", AutoKeepRules.itemKey("talks", "A Course", "plex:1"));
        assertEquals("list:talks", AutoKeepRules.itemKey("talks", "", "plex:1"));
        assertEquals("item:plex:1", AutoKeepRules.itemKey("", null, "plex:1"));
    }

    @Test public void theThresholdIsMinutesHeard() {
        assertFalse(AutoKeepRules.minutesReached(9 * MIN + 59_000, 10));
        assertTrue(AutoKeepRules.minutesReached(10 * MIN, 10));
        assertTrue("never below a minute", AutoKeepRules.minutesReached(MIN, 0));
    }

    @Test public void minutesAddUpOverSittingsAndOnlyWhilePlaying() {
        Map<String, Long> totals = new HashMap<>();
        ListenMeter.Store store = new ListenMeter.Store() {
            @Override public long heardMs(String key) { return totals.getOrDefault(key, 0L); }
            @Override public void setHeardMs(String key, long ms) { totals.put(key, ms); }
        };
        ListenMeter m = new ListenMeter(store);
        m.play("album:book", 0);
        assertEquals(4 * MIN, m.step(4 * MIN));
        m.pause(6 * MIN);
        assertEquals("paused time is not counted", 6 * MIN, (long) totals.get("album:book"));
        assertEquals(6 * MIN, m.step(60 * MIN));
        // The next day, a new meter (a new process) goes on from the stored total.
        ListenMeter tomorrow = new ListenMeter(store);
        tomorrow.play("album:book", 1_000_000);
        assertEquals(10 * MIN, tomorrow.step(1_000_000 + 4 * MIN));
        // Another item counts on its own.
        tomorrow.play("album:other", 1_000_000 + 4 * MIN);
        assertEquals(MIN, tomorrow.step(1_000_000 + 5 * MIN));
        assertEquals(10 * MIN, (long) totals.get("album:book"));
    }

    @Test public void oneStepNeverAddsMoreThanFiveMinutes() {
        Map<String, Long> totals = new HashMap<>();
        ListenMeter m = new ListenMeter(new ListenMeter.Store() {
            @Override public long heardMs(String key) { return totals.getOrDefault(key, 0L); }
            @Override public void setHeardMs(String key, long ms) { totals.put(key, ms); }
        });
        m.play("k", 0);
        assertEquals(ListenMeter.MAX_STEP_MS, m.step(3 * 60 * MIN));
    }

    // ── what is kept ─────────────────────────────────────────────────────────

    private static final List<String> PARTS = Arrays.asList("p1", "p2", "p3", "p4", "p5");

    @Test public void aBookIsAllItsPartsWithTheCurrentOneFirst() {
        assertEquals(Arrays.asList("p3", "p4", "p5", "p1", "p2"), AutoKeepRules.bookOrder(PARTS, "p3"));
        assertEquals(PARTS, AutoKeepRules.scope(false, PARTS, "p1", false, false));
        assertEquals(Collections.emptyList(), AutoKeepRules.payloadScope(PARTS, AutoKeepRules.bookOrder(PARTS, "p3")));
    }

    @Test public void aSeriesIsTheCurrentLectureAndTheNextTwo() {
        assertEquals(Arrays.asList("p2", "p3", "p4"), AutoKeepRules.scope(true, PARTS, "p2", false, false));
        assertEquals("fewer at the end", Arrays.asList("p4", "p5"), AutoKeepRules.window(PARTS, "p4", 2));
        assertEquals(Collections.singletonList("p9"), AutoKeepRules.window(PARTS, "p9", 2));
        assertEquals(Arrays.asList("p2", "p3", "p4"), AutoKeepRules.payloadScope(PARTS, Arrays.asList("p2", "p3", "p4")));
        // The window moves on: the same three in any order is nothing to do.
        assertTrue(AutoKeepRules.sameParts(Arrays.asList("p4", "p2", "p3"), Arrays.asList("p2", "p3", "p4")));
        assertFalse(AutoKeepRules.sameParts(Arrays.asList("p2", "p3", "p4"), Arrays.asList("p3", "p4", "p5")));
    }

    @Test public void onMobileDataOnlyTheCurrentPartAndOnlyWhenAllowed() {
        assertNull("mobile data not allowed: nothing now", AutoKeepRules.scope(false, PARTS, "p2", true, false));
        assertEquals(Collections.singletonList("p2"), AutoKeepRules.scope(false, PARTS, "p2", true, true));
        assertEquals(Collections.singletonList("p2"), AutoKeepRules.scope(true, PARTS, "p2", true, true));
    }

    // ── room ─────────────────────────────────────────────────────────────────

    @Test public void automaticKeepsHaveAQuarterOfTheLimitAndPushNothingOut() {
        long limit = 4_000_000_000L;
        assertTrue(AutoKeepRules.fits(0, 900_000_000L, 1_000_000_000L, limit));
        assertFalse("over the automatic share", AutoKeepRules.fits(500_000_000L, 600_000_000L, 1_000_000_000L, limit));
        assertFalse("manual keeps fill the limit: nothing is evicted", AutoKeepRules.fits(0, 200_000_000L, 3_900_000_000L, limit));
        assertTrue(AutoKeepRules.fits(0, 1_000_000_000L, 0, limit));
    }

    // ── removal ──────────────────────────────────────────────────────────────

    @Test public void finishedGoesADayLaterAndUnplayedAfterThirtyDays() {
        long g = AutoKeepRules.FINISHED_GRACE_MS, st = AutoKeepRules.STALE_MS, now = 100 * DAY;
        assertNull(AutoKeepRules.removal(true, now - g + MIN, now, now, g, st));
        assertEquals("finished", AutoKeepRules.removal(true, now - g, now, now, g, st));
        assertEquals("stale", AutoKeepRules.removal(true, 0, now - 30 * DAY, now, g, st));
        assertNull(AutoKeepRules.removal(true, 0, now - 29 * DAY, now, g, st));
        assertNull("a manual keep is never removed by these rules", AutoKeepRules.removal(false, now - 9 * DAY, now - 99 * DAY, now, g, st));
        assertEquals("a clock set back makes nothing wait forever",
                null, AutoKeepRules.removal(true, now + 5 * DAY, 0, now, g, st));
        assertEquals(now - g + MIN + g, AutoKeepRules.nextDue(true, now - g + MIN, now, now, g, st));
        assertEquals(0, AutoKeepRules.nextDue(false, now, now, now, g, st));
    }

    @Test public void aPartHeardTo97PercentIsFinished() {
        assertTrue(AutoKeepRules.heardToEnd(970, 1000));
        assertFalse(AutoKeepRules.heardToEnd(960, 1000));
        assertFalse(AutoKeepRules.heardToEnd(10, 0));
    }

    @Test public void onlyADebuggableBuildShortensThePeriods() throws Exception {
        JSONObject debug = new JSONObject().put("graceMin", 2).put("staleMin", 5).put("afterMin", 1);
        AutoKeepRules.Timing release = AutoKeepRules.Timing.from(debug, false);
        assertEquals(AutoKeepRules.FINISHED_GRACE_MS, release.graceMs);
        assertEquals(AutoKeepRules.STALE_MS, release.staleMs);
        assertEquals(10, release.afterMin(10));
        AutoKeepRules.Timing check = AutoKeepRules.Timing.from(debug, true);
        assertEquals(2 * MIN, check.graceMs);
        assertEquals(5 * MIN, check.staleMs);
        assertEquals(1, check.afterMin(10));
        assertEquals(AutoKeepRules.FINISHED_GRACE_MS, AutoKeepRules.Timing.from(new JSONObject(), true).graceMs);
    }

    // ── words ────────────────────────────────────────────────────────────────

    @Test public void theDownloadsNotificationNamesAnAutomaticKeep() {
        assertEquals("Keeping The Hobbit for offline", AutoKeepRules.notificationTitle(1, 0, 14, Collections.singletonList("The Hobbit")));
        assertEquals("Keeping 2 items for offline", AutoKeepRules.notificationTitle(2, 1, 9, Arrays.asList("A", "B")));
        assertEquals("Keeping 2 items · 3 of 26", AutoKeepRules.notificationTitle(2, 3, 26, Collections.singletonList("A")));
        assertEquals("Keeping 1 item", AutoKeepRules.notificationTitle(0, 0, 0, Collections.emptyList()));
    }

    @Test public void removalsAreSaidPlainly() {
        assertEquals("Removed: finished", AutoKeepRules.removedWords("finished"));
        assertEquals("Removed: not played for 30 days", AutoKeepRules.removedWords("stale"));
        assertEquals("Not kept automatically: needs room", AutoKeepRules.NEEDS_ROOM);
    }

    // ── an automatic keep that waits for Wi-Fi is shown, and goes on mobile data this time ──

    @Test public void anAutomaticKeepWaitsForWifiOnlyOnMeteredDataNotAllowedForKeeps() {
        assertTrue("connected, metered, keeps held to Wi-Fi", AutoKeepRules.waitsForWifi(true, true, false));
        assertFalse("mobile data allowed (or 'this time')", AutoKeepRules.waitsForWifi(true, true, true));
        assertFalse("on Wi-Fi", AutoKeepRules.waitsForWifi(true, false, false));
        assertFalse("offline is not waiting for Wi-Fi: it is tried again", AutoKeepRules.waitsForWifi(false, true, false));
    }

    @Test public void theWaitingRowIsNamedAfterTheBookNotThePart() {
        assertEquals("Purgatorio", AutoKeepRules.pendingTitle("Purgatorio", "Canto 1"));
        assertEquals("Canto 1", AutoKeepRules.pendingTitle("", "Canto 1"));
        assertEquals("Canto 1", AutoKeepRules.pendingTitle(null, "Canto 1"));
        assertEquals("a book", AutoKeepRules.pendingTitle(null, null));
    }

    @Test public void aPendingKeepCarriesItsTitleAndCoverAndReadsBackOlderOnesWithNone() throws Exception {
        String json = AutoKeepRules.pendingJson("talks", 600_000L, 5L, "Purgatorio", "https://x/a.jpg");
        JSONObject p = new JSONObject(json);
        assertEquals("Purgatorio", p.getString("title"));
        assertEquals("https://x/a.jpg", p.getString("art"));
        assertEquals("talks", p.getString("listId"));
        // One written before titles (an older build) still reads: its row says "a book".
        assertEquals("a book", AutoKeepRules.pendingTitle(new JSONObject("{\"listId\":\"\",\"heardMs\":1}").optString("title", ""), null));
    }

    // ── review of 215: what happens to the waiting record after an attempt ──

    @Test public void aMobileDataPartialKeepLeavesTheRecordForTheRestAndASettledOutcomeRemovesIt() {
        assertTrue("part kept on mobile data: the rest still waits for Wi-Fi", AutoKeepRules.keepsPending(AutoKeepRules.KEPT_PART));
        assertFalse("kept whole", AutoKeepRules.keepsPending(AutoKeepRules.SETTLED));
        assertTrue("a transient failure", AutoKeepRules.keepsPending(AutoKeepRules.RETRY));
    }

    // ── "Use mobile data once" is for the row it was chosen on ──

    @Test public void mobileOnceAppliesToAutomaticKeepsOnlyForTheChosenItem() {
        assertTrue(AutoKeepRules.mobileOnceAppliesTo("plex:5", "plex:5"));
        assertFalse(AutoKeepRules.mobileOnceAppliesTo("plex:5", "plex:6"));
        assertFalse("a manual keep's 'this time' (no chosen item) never opens automatic keeps", AutoKeepRules.mobileOnceAppliesTo("", "plex:5"));
        assertFalse(AutoKeepRules.mobileOnceAppliesTo(null, "plex:5"));
    }

    @Test public void theWifiReturnDecisionPerItem() {
        // connected, metered, onCellular, chosenId, id
        assertTrue("Wi-Fi", AutoKeepRules.tryNow(true, false, false, "", "plex:5"));
        assertFalse("mobile data, not allowed, nothing chosen", AutoKeepRules.tryNow(true, true, false, "", "plex:5"));
        assertTrue("mobile data chosen for this item", AutoKeepRules.tryNow(true, true, false, "plex:5", "plex:5"));
        assertFalse("mobile data chosen for another item", AutoKeepRules.tryNow(true, true, false, "plex:6", "plex:5"));
        assertTrue("mobile data allowed in settings", AutoKeepRules.tryNow(true, true, true, "", "plex:5"));
        assertFalse("offline", AutoKeepRules.tryNow(false, false, false, "", "plex:5"));
    }

    // ── a record that never settles ages out; no rows when automatic keep is off ──

    @Test public void aWaitingRecordAgesOutAfterTwoWeeks() {
        long now = 100 * DAY;
        assertFalse(AutoKeepRules.pendingStale(now - 13 * DAY, now));
        assertTrue(AutoKeepRules.pendingStale(now - 15 * DAY, now));
        assertFalse("no time recorded: not stale", AutoKeepRules.pendingStale(0, now));
    }

    @Test public void theWaitingRowIsDrawnOnlyWhileAutomaticKeepIsOnTheRecordIsFreshAndNothingHoldsTheTrack() {
        long now = 100 * DAY;
        assertTrue(AutoKeepRules.drawsPending(true, now - DAY, now, false));
        assertFalse("automatic keep is off: no retry is coming", AutoKeepRules.drawsPending(false, now - DAY, now, false));
        assertFalse("stale", AutoKeepRules.drawsPending(true, now - 20 * DAY, now, false));
        assertFalse("kept already (its own row shows)", AutoKeepRules.drawsPending(true, now - DAY, now, true));
    }

    // ── a manual keep clears the waiting-row decline for its tracks ──

    @Test public void aManualKeepClearsTheWaitingDeclineOfItsTracks() {
        assertEquals(Arrays.asList("autoPendingDeclined.plex:1", "autoPendingDeclined.plex:2"),
                AutoKeepRules.declinedKeysFor(Arrays.asList("plex:1", "plex:2")));
        assertTrue(AutoKeepRules.declinedKeysFor(null).isEmpty());
    }

    // ── the kept item's own track id is not a waiting row ──

    @Test public void removingARowIsTheWaitingBranchOnlyWhenNothingKeptHoldsIt() {
        assertTrue(AutoKeepRules.removesWaiting(true, false));
        assertFalse("a kept single-track item is removed for real", AutoKeepRules.removesWaiting(true, true));
        assertFalse(AutoKeepRules.removesWaiting(false, false));
    }

    @Test public void aPendingRecordReadsBackThroughThePendingJsonWriter() throws Exception {
        String json = AutoKeepRules.pendingJson("talks", 90_000L, 7L, "Reason & Faith", "https://x/a.jpg");
        JSONObject back = new JSONObject(json);
        assertEquals("Reason & Faith", AutoKeepRules.pendingTitle(back.optString("title", ""), null));
        assertEquals(90_000L, back.getLong("heardMs"));
        assertEquals(7L, back.getLong("at"));
        assertFalse(AutoKeepRules.pendingStale(back.getLong("at"), 7L + DAY));
    }

    // ── review of 216: the record for the rest of a book kept in part survives until an unmetered link ──

    @Test public void aKeptInPartBookOnAMeteredLinkIsSkippedSoItsRecordSurvivesTheSecondPass() {
        // pass 1 (mobile data): kept the part -> KEPT_PART; pass 2 on the same metered link must not "settle" it again
        assertTrue(AutoKeepRules.skipRestOnMetered(true, true));
        assertFalse("not yet kept: the first attempt goes", AutoKeepRules.skipRestOnMetered(true, false));
        assertFalse("on Wi-Fi the rest is fetched", AutoKeepRules.skipRestOnMetered(false, true));
    }

    @Test public void theOutcomeOfAKeepOnMobileDataIsPartWhenTheScopeIsNotTheWholeBook() {
        List<String> all = Arrays.asList("a", "b", "c");
        assertEquals(AutoKeepRules.KEPT_PART, AutoKeepRules.keptOutcome(true, all, Collections.singletonList("b")));
        assertEquals("on Wi-Fi the scope is the whole book", AutoKeepRules.SETTLED, AutoKeepRules.keptOutcome(false, all, all));
        assertEquals("a one-part book kept whole on mobile data", AutoKeepRules.SETTLED, AutoKeepRules.keptOutcome(true, Collections.singletonList("a"), Collections.singletonList("a")));
        assertFalse("after the Wi-Fi attempt that keeps the rest the record is gone", AutoKeepRules.keepsPending(AutoKeepRules.keptOutcome(false, all, all)));
        assertTrue("the same-metered attempt keeps it", AutoKeepRules.keepsPending(AutoKeepRules.keptOutcome(true, all, Collections.singletonList("b"))));
    }

    @Test public void aNoArgumentMobileOnceNeverOverwritesTheChosenRow() {
        assertEquals("plex:5", AutoKeepRules.onceFor("plex:5", "", false));
        assertEquals("plex:5", AutoKeepRules.onceFor("", "plex:5", true));
        assertEquals("a chosen id with no waiting record is not recorded", "", AutoKeepRules.onceFor("", "plex:9", false));
        assertEquals("plex:6", AutoKeepRules.onceFor("plex:5", "plex:6", true));
    }

    // ── one source of truth for the waiting rows (acceptance 217: rows came and went) ──

    private static Map<String, String> records(String... idAt) {
        Map<String, String> m = new java.util.LinkedHashMap<>();
        for (int i = 0; i < idAt.length; i += 2) {
            m.put("autoPending." + idAt[i], AutoKeepRules.pendingJson("", 600_000L, Long.parseLong(idAt[i + 1]), "Book " + idAt[i], ""));
        }
        return m;
    }

    @Test public void theWaitingRowsAreTheSameOnEveryWriteAndAfterARestart() throws Exception {
        long now = 100 * DAY;
        Map<String, String> recs = records("plex:1", String.valueOf(now - DAY), "plex:2", String.valueOf(now - 2 * DAY));
        java.util.Set<String> held = new java.util.HashSet<>();
        List<JSONObject> first = AutoKeepRules.pendingRows(recs, held, true, now, id -> true);
        List<JSONObject> jobRewrite = AutoKeepRules.pendingRows(recs, held, true, now, id -> true);
        List<JSONObject> afterRestart = AutoKeepRules.pendingRows(new java.util.LinkedHashMap<>(recs), new java.util.HashSet<>(), true, now, id -> true);
        assertEquals(2, first.size());
        assertEquals(first.toString(), jobRewrite.toString());
        assertEquals(first.toString(), afterRestart.toString());
        assertEquals("plex:1", first.get(0).getString("contentId"));
        assertTrue(first.get(0).getBoolean("pendingAuto"));
        assertEquals("waiting-wifi", first.get(0).getString("state"));
        assertEquals("Book plex:1", first.get(0).getString("title"));
    }

    @Test public void aRowIsLeftOutOnlyForARealKeepStaleRecordOrAutomaticKeepOff() throws Exception {
        long now = 100 * DAY;
        Map<String, String> recs = records("plex:1", String.valueOf(now - DAY), "plex:2", String.valueOf(now - 20 * DAY));
        Map<String, String> fresh = records("plex:1", String.valueOf(now - DAY), "plex:3", String.valueOf(now - DAY));
        List<JSONObject> notHeld = AutoKeepRules.pendingRows(fresh, new java.util.HashSet<>(Arrays.asList("plex:1")), true, now, id -> true);
        assertEquals("held by a kept item this pass: its own row shows", 1, notHeld.size());
        assertEquals("plex:3", notHeld.get(0).getString("contentId"));
        List<JSONObject> rows = AutoKeepRules.pendingRows(recs, new java.util.HashSet<>(), true, now, id -> true);
        assertEquals("the stale one is not drawn", 1, rows.size());
        assertEquals(0, AutoKeepRules.pendingRows(recs, new java.util.HashSet<>(), false, now, id -> true).size());
        assertEquals("waiting-home", AutoKeepRules.pendingRows(recs, new java.util.HashSet<>(), true, now, id -> false).get(0).getString("state"));
    }

    @Test public void aRemovedKeepTakesItsWaitingRecordsWithIt() {
        assertEquals(Arrays.asList("autoPending.plex:1", "autoPending.plex:2"), AutoKeepRules.pendingKeysFor(Arrays.asList("plex:1", "plex:2")));
        assertTrue(AutoKeepRules.pendingKeysFor(null).isEmpty());
    }

    @Test public void aHymnIsMusicAndNeverKeptByTheListRule() {
        assertFalse("a hymn from a list, even a long one", AutoKeepRules.eligible(false, "hymn", "text:hymn", 9 * MIN));
        assertTrue("a talk from a conference", AutoKeepRules.eligible(false, "talk", "text:talk/ldsgc/ldsgc202510", 13 * MIN));
        assertTrue("a chapter from a book", AutoKeepRules.eligible(false, "scripture", "text:scripture/bom/alma", 10 * MIN));
        assertFalse("a single short talk is not a book's length", AutoKeepRules.eligible(false, "talk", "", 13 * MIN));
        assertFalse("a shared item never", AutoKeepRules.eligible("share:s0123456789ab", false, "talk", "x", 30 * MIN));
        assertTrue("no text kind: unchanged", AutoKeepRules.eligible("plex:1", false, "", "talks", 15 * MIN));
    }
}
