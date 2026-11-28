package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

/** The intent-versus-actual machine (ops spec 2026-11-28-player-intent-vs-actual): its whole phase table, on a fake clock. */
public class IntentTest {
    private long now = 100_000;

    private Intent<Integer> volume() {
        return new Intent<>(() -> now, (i, a) -> Math.abs(i - a) <= 2, Intent.Words.of(
                i -> "Setting volume to " + i + "…", (screen, i, a) -> screen + "’s volume didn’t change"));
    }

    @Test public void settledShowsTheActual() {
        Intent<Integer> v = volume();
        assertEquals(Intent.Phase.SETTLED, v.phase());
        assertEquals(Integer.valueOf(55), v.shown(55));
        assertFalse(v.showsCue());
        assertEquals("", v.line("Office"));
    }

    @Test public void aFastPlayerLooksInstantWithNoCueUnder300ms() {
        Intent<Integer> v = volume();
        v.ask(40);
        assertEquals(Intent.Phase.SENT, v.phase());
        assertEquals("the intent at once", Integer.valueOf(40), v.shown(55));
        assertFalse(v.showsCue());
        now += 299;
        assertEquals(Intent.Phase.SENT, v.phase());
    }

    @Test public void overThreeHundredMsItIsPendingWithAQuietCue() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 300;
        assertEquals(Intent.Phase.PENDING, v.phase());
        assertTrue(v.showsCue());
        assertEquals("Setting volume to 40…", v.line("Office"));
        assertEquals(Integer.valueOf(40), v.shown(55));
    }

    @Test public void aReportThatMatchesClosesTheGapAndTheActualIsShownFromThere() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 1_000;
        v.report(41, now, false, false, "");
        assertEquals(Intent.Phase.SETTLED, v.phase());
        assertEquals(Integer.valueOf(41), v.shown(41));
        assertFalse(v.showsCue());
    }

    @Test public void aReportStampedBeforeTheIntentCannotCloseOrContradictIt() {
        Intent<Integer> v = volume();
        long before = now - 500;
        v.ask(40);
        now += 2_000;
        v.report(40, before, false, false, "");
        assertTrue("a matching report from before does not close it", v.isOpen());
        v.report(10, before, false, false, "");
        assertTrue("an old one cannot contradict it either", v.isOpen());
    }

    @Test public void theNewestIntentSupersedesTheOldSilently() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 1_000;
        v.ask(70);
        now += 400;
        assertEquals(Integer.valueOf(70), v.shown(55));
        assertEquals("Setting volume to 70…", v.line("Office"));
        v.report(40, now + 1, false, false, "");
        assertTrue("the old target no longer closes it", v.isOpen());
        v.report(70, now + 2, false, false, "");
        assertFalse(v.isOpen());
        assertEquals("nothing is said about the dropped one", "", v.line("Office"));
    }

    @Test public void bufferingIsCatchingUpNotAnErrorAndExtendsTheWait() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 14_000;
        v.report(55, now, true, false, "");
        assertEquals(Intent.Phase.CATCHING_UP, v.phase());
        assertTrue(v.showsCue());
        now += 10_000;   // 24 s after: past 15 s, inside 30 s while buffering
        assertTrue(v.isOpen());
        v.report(55, now, true, false, "");
        now += 7_000;   // 31 s
        assertFalse("never past 30 s", v.isOpen());
        assertEquals("never acknowledged: it did not answer", Intent.Phase.NO_ANSWER, v.phase());
        assertEquals("Office didn\u2019t answer", v.line("Office"));
    }

    @Test public void aTimeoutShowsTheActualWithPlainWordsForAFewSeconds() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 15_000;
        v.report(55, now, false, false, "");
        assertEquals(Intent.Phase.CONTRADICTED, v.phase());
        assertFalse(v.isOpen());
        assertEquals("the actual is shown", Integer.valueOf(55), v.shown(55));
        assertEquals("Office’s volume didn’t change", v.line("Office"));
        now += Intent.LINE_MS + 1;
        assertEquals(Intent.Phase.SETTLED, v.phase());
        assertEquals("", v.line("Office"));
    }

    @Test public void aFreshUnmatchedReportAfterTheAckBeyondTheGraceIsContradicted() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 1_000;
        v.acknowledged();
        v.report(55, now + 1, false, false, "");
        assertTrue("within the grace the player may still be moving", v.isOpen());
        now += Intent.GRACE_AFTER_ACK_MS + 1;
        v.report(55, now, false, false, "");
        assertEquals(Intent.Phase.CONTRADICTED, v.phase());
    }

    @Test public void someoneElsesChangeIsTheirsNotOurFailure() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 2_000;
        v.report(10, now, false, false, "the TV remote");
        assertEquals(Intent.Phase.OVERRIDDEN, v.phase());
        assertFalse(v.isOpen());
        assertEquals(Integer.valueOf(10), v.shown(10));
        assertEquals("Changed by the TV remote", v.line("Office"));
    }

    @Test public void lostContactGreysTheIntentAndNothingSnapsUntilContactReturns() {
        Intent<Integer> v = volume();
        v.ask(40);
        now += 2_000;
        v.report(0, now, false, true, "");
        assertEquals(Intent.Phase.LOST, v.phase());
        assertEquals(Integer.valueOf(40), v.shown(55));
        assertTrue(v.greyed());
        assertEquals("Can’t reach Office · trying", v.line("Office"));
        now += 60_000;
        v.report(0, now, false, true, "");
        assertEquals("a long loss is not a timeout", Intent.Phase.LOST, v.phase());
        v.report(40, now + 10, false, false, "");
        assertEquals(Intent.Phase.SETTLED, v.phase());
        assertFalse(v.greyed());
    }

    @Test public void lostContactReturningToAnOldValueResumesTheCountdown() {
        Intent<Integer> v = volume();
        v.ask(40);
        v.report(0, now + 1, false, true, "");
        now += 1_000;
        v.report(55, now, false, false, "");
        assertEquals(Intent.Phase.PENDING, v.phase());
    }

    @Test public void theAnnouncementIsMadeOncePerGap() {
        Intent<Integer> v = volume();
        v.ask(40);
        assertNull("no cue yet, nothing to say", v.announcement("Office"));
        now += 400;
        v.phase();
        assertEquals("Setting volume to 40…", v.announcement("Office"));
        assertNull("not again", v.announcement("Office"));
        v.ask(60);
        now += 400;
        assertEquals("a new gap is announced", "Setting volume to 60…", v.announcement("Office"));
        now += 15_000;
        v.report(5, now, false, false, "");
        assertEquals("Office’s volume didn’t change", v.announcement("Office"));
        assertNull(v.announcement("Office"));
    }

    @Test public void anAckedCommandWithReportsOfNoEvidenceArrivesUnconfirmedWithNoFailure() {
        Intent<Integer> v = volume();
        v.ask(40);
        v.acknowledged();
        now += 1_000;
        v.report(0, now, false, false, "", false);
        assertFalse("the cue is dropped", v.isOpen());
        assertTrue(v.unconfirmed());
        assertEquals(Intent.Phase.SETTLED, v.phase());
        assertEquals("", v.line("Office"));
        assertEquals("the target stays shown, no snap back", Integer.valueOf(40), v.shown(0));
    }

    @Test public void aTimeoutAfterAnAckWithoutEvidenceIsUnconfirmedNotContradicted() {
        Intent<Integer> v = volume();
        v.ask(40);
        v.acknowledged();
        now += 20_000;
        assertFalse(v.isOpen());
        assertTrue(v.unconfirmed());
        assertEquals("", v.line("Office"));
    }

    @Test public void anAckedCommandContradictedByEvidenceElsewhereIsContradicted() {
        Intent<Integer> v = volume();
        v.ask(40);
        v.acknowledged();
        now += 5_000;
        v.report(70, now, false, false, "", true);
        assertEquals(Intent.Phase.CONTRADICTED, v.phase());
        assertEquals(Integer.valueOf(70), v.shown(70));
    }

    @Test public void anUnconfirmedArrivalIsReplacedByTheFirstReportWithEvidence() {
        Intent<Integer> v = volume();
        v.ask(40);
        v.acknowledged();
        now += 1_000;
        v.report(0, now, false, false, "", false);
        now += 1_000;
        v.report(41, now, false, false, "", true);
        assertFalse(v.unconfirmed());
        assertEquals(Integer.valueOf(41), v.shown(41));
        assertEquals(Intent.Phase.SETTLED, v.phase());
    }
}
