package net.kckern.daylight.cap.mediaservice;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * The kept-text recheck an automatic keep over a manual one asks: once per collection per hour,
 * the hour counted only from a pass that reached home, one pass at a time.
 */
public class TextRecheckTest {
    @Test public void onceAnHourPerCollectionAfterAPassThatReachedHome() {
        TextRecheck r = new TextRecheck();
        long t = 1_000_000L;
        assertTrue("first time", r.begin("plex:1", t));
        r.done("plex:1", t, true);
        assertFalse("each track change after it", r.begin("plex:1", t + 60_000));
        assertFalse(r.begin("plex:1", t + TextRecheck.EVERY_MS - 1));
        assertTrue("another collection", r.begin("readalong:scripture/bom", t + 60_000));
        assertTrue("an hour on", r.begin("plex:1", t + TextRecheck.EVERY_MS));
    }

    @Test public void aPassStillRunningIsNotStartedTwice() {
        TextRecheck r = new TextRecheck();
        assertTrue(r.begin("plex:1", 1_000L));
        assertFalse("the next track change while it runs", r.begin("plex:1", 2_000L));
        r.done("plex:1", 3_000L, true);
        assertFalse(r.begin("plex:1", 4_000L));
    }

    @Test public void aPassThatNeverReachedHomeDoesNotUseTheHour() {
        TextRecheck r = new TextRecheck();
        assertTrue(r.begin("plex:1", 1_000L));
        r.done("plex:1", 1_500L, false);
        assertTrue("home was away: asked again at the next track change", r.begin("plex:1", 2_000L));
    }

    /** stop() drops queued passes unrun (shutdownNow): none stays running, so the next start can ask again. */
    @Test public void clearingRunningLetsADroppedPassStartAgain() {
        TextRecheck r = new TextRecheck();
        assertTrue(r.begin("plex:1", 1_000L));
        r.clearRunning();
        assertTrue("its done() never came", r.begin("plex:1", 2_000L));
        r.done("plex:1", 2_000L, true);
        r.clearRunning();
        assertFalse("the hour a reached pass started stands", r.begin("plex:1", 3_000L));
    }

    @Test public void aClockThatWentBackIsDueAgain() {
        TextRecheck r = new TextRecheck();
        assertTrue(r.begin("plex:1", 5_000_000L));
        r.done("plex:1", 5_000_000L, true);
        assertTrue(r.begin("plex:1", 1_000L));
    }

    @Test public void noIdIsNeverDue() {
        TextRecheck r = new TextRecheck();
        assertFalse(r.begin("", 1L));
        assertFalse(r.begin(null, 1L));
        r.done(null, 1L, true);   // nothing to record
    }
}
