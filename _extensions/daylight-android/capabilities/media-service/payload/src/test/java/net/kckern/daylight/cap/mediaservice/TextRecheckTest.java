package net.kckern.daylight.cap.mediaservice;

import org.junit.Test;

import static org.junit.Assert.*;

/** The kept-text recheck an automatic keep over a manual one asks: once per collection per hour. */
public class TextRecheckTest {
    @Test public void onceAnHourPerCollection() {
        TextRecheck r = new TextRecheck();
        long t = 1_000_000L;
        assertTrue("first time", r.due("plex:1", t));
        assertFalse("each track change after it", r.due("plex:1", t + 60_000));
        assertFalse(r.due("plex:1", t + TextRecheck.EVERY_MS - 1));
        assertTrue("another collection", r.due("readalong:scripture/bom", t + 60_000));
        assertTrue("an hour on", r.due("plex:1", t + TextRecheck.EVERY_MS));
        assertFalse(r.due("plex:1", t + TextRecheck.EVERY_MS + 1));
    }

    @Test public void aClockThatWentBackIsDueAgain() {
        TextRecheck r = new TextRecheck();
        assertTrue(r.due("plex:1", 5_000_000L));
        assertTrue(r.due("plex:1", 1_000L));
    }

    @Test public void noIdIsNeverDue() {
        TextRecheck r = new TextRecheck();
        assertFalse(r.due("", 1L));
        assertFalse(r.due(null, 1L));
    }
}
