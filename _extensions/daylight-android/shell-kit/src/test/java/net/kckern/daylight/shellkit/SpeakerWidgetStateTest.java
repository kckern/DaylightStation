package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import net.kckern.daylight.shellkit.SpeakerWidgetState.Phase;

import org.junit.Test;

/** A speaker widget's card: what each phase says, and how long it says it. */
public class SpeakerWidgetStateTest {
    private static final long T = 1_000_000;

    @Test public void startingLastsUntilTheStartRunsOutThenSettles() {
        assertEquals(Phase.STARTING, SpeakerWidgetState.shown(Phase.STARTING, T, T));
        assertEquals("a speaker takes 15 to 20 s", Phase.STARTING, SpeakerWidgetState.shown(Phase.STARTING, T, T + 20_000));
        assertEquals(Phase.STARTING, SpeakerWidgetState.shown(Phase.STARTING, T, T + SpeakerWidgetState.START_MS));
        assertEquals("its service died: a timeout", Phase.TIMEOUT,
                SpeakerWidgetState.shown(Phase.STARTING, T, T + SpeakerWidgetState.START_MS + 10_000));
        assertEquals(Phase.READY, SpeakerWidgetState.shown(Phase.STARTING, T, T + SpeakerWidgetState.START_MS + 60_000));
        assertEquals(60_000, SpeakerWidgetState.START_MS);
    }

    @Test public void aRefusalBusyOrTimeoutSettlesBackToThePlainCard() {
        for (Phase p : new Phase[] { Phase.BUSY, Phase.UNCHECKED, Phase.REFUSED, Phase.TIMEOUT }) {
            assertEquals(p, SpeakerWidgetState.shown(p, T, T + 1_000));
            assertEquals(p.name(), Phase.READY, SpeakerWidgetState.shown(p, T, T + SpeakerWidgetState.SETTLE_MS));
            assertEquals(SpeakerWidgetState.SETTLE_MS - 1_000, SpeakerWidgetState.nextChangeIn(p, T, T + 1_000));
        }
        assertEquals(Phase.READY, SpeakerWidgetState.shown(Phase.PLAYING, T, T + SpeakerWidgetState.PLAYING_MAX_MS));
        assertEquals("gone stays until a tap checks again", Phase.GONE, SpeakerWidgetState.shown(Phase.GONE, T, T + 86_400_000L));
        assertEquals(-1, SpeakerWidgetState.nextChangeIn(Phase.GONE, T, T));
        assertEquals(Phase.READY, SpeakerWidgetState.shown(null, T, T));
    }

    @Test public void theCardWordsAreShortAndTheSentenceIsSpoken() {
        String n = "Bedroom Bulb Speaker";
        assertEquals("", SpeakerWidgetState.words(Phase.READY, ""));
        assertEquals("Starting\u2026", SpeakerWidgetState.words(Phase.STARTING, ""));
        assertEquals("Playing", SpeakerWidgetState.words(Phase.PLAYING, ""));
        assertEquals("Already playing \u00b7 tap to replace", SpeakerWidgetState.words(Phase.BUSY, ""));
        assertEquals("Couldn't check \u00b7 tap to play", SpeakerWidgetState.words(Phase.UNCHECKED, ""));
        assertEquals("a server sentence never goes on the card", "Couldn't start",
                SpeakerWidgetState.words(Phase.REFUSED, "Bedroom Bulb Speaker is off. Turn it on at the wall and try again."));
        assertEquals("Can't reach home", SpeakerWidgetState.words(Phase.REFUSED, "Can't reach home"));
        assertEquals("Didn't start", SpeakerWidgetState.words(Phase.TIMEOUT, ""));
        assertEquals("Speaker gone \u00b7 choose another", SpeakerWidgetState.words(Phase.GONE, ""));
        for (Phase p : Phase.values()) {
            String w = SpeakerWidgetState.words(p, "A very long sentence from the server that would never fit on a small card");
            assertTrue(p + ": " + w, w.length() <= SpeakerWidgetState.CARD_WORDS_MAX);
        }
        assertEquals("the server's sentence is what a screen reader hears", "Bedroom Bulb Speaker is off.",
                SpeakerWidgetState.spoken(Phase.REFUSED, n, " Bedroom Bulb Speaker is off. "));
        assertEquals("Bedroom Bulb Speaker couldn't start it", SpeakerWidgetState.spoken(Phase.REFUSED, n, ""));
        assertEquals("Playing on Bedroom Bulb Speaker", SpeakerWidgetState.spoken(Phase.PLAYING, n, ""));
        assertEquals("Bedroom Bulb Speaker didn't start playing", SpeakerWidgetState.spoken(Phase.TIMEOUT, n, ""));
        assertEquals("Bedroom Bulb Speaker isn't available any more. Choose another speaker for this widget.",
                SpeakerWidgetState.spoken(Phase.GONE, n, ""));
        assertEquals("The speaker didn't start playing", SpeakerWidgetState.spoken(Phase.TIMEOUT, "", ""));
        assertEquals("", SpeakerWidgetState.spoken(Phase.READY, n, ""));
    }

    @Test public void aPlayingCardNobodyRefreshesGoesPlainWithinTenMinutes() {
        assertEquals(10 * 60_000L, SpeakerWidgetState.PLAYING_MAX_MS);
        assertEquals(Phase.PLAYING, SpeakerWidgetState.shown(Phase.PLAYING, T, T + 9 * 60_000));
        assertEquals(Phase.READY, SpeakerWidgetState.shown(Phase.PLAYING, T, T + 10 * 60_000));
        assertEquals("an alarm redraws it then", 60_000, SpeakerWidgetState.nextChangeIn(Phase.PLAYING, T, T + 9 * 60_000));
        assertFalse(SpeakerWidgetState.refreshDue(T, T + 30_000));
        assertTrue("refreshed about once a minute while the remote reads it playing", SpeakerWidgetState.refreshDue(T, T + 60_000));
    }

    @Test public void aStartingCardWhoseServiceDiedHasARedrawDueForItsTimeout() {
        long in = SpeakerWidgetState.nextChangeIn(Phase.STARTING, T, T);
        assertEquals(65_000, in);
        assertEquals(Phase.TIMEOUT, SpeakerWidgetState.shown(Phase.STARTING, T, T + in));
        assertEquals("then settles", Phase.READY, SpeakerWidgetState.shown(Phase.STARTING, T,
                T + in + SpeakerWidgetState.nextChangeIn(Phase.STARTING, T, T + in)));
        assertEquals("daylight-widget://speaker-redraw/7", SpeakerWidgetState.redrawData(7));
    }

    /** Deleting a widget cancels its redraw alarm (the same PendingIntent schedule set, looked up without creating one). */
    @Test public void forgettingAWidgetCancelsItsAlarm() throws Exception {
        String src = new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(
                "src/main/java/net/kckern/daylight/shellkit/SpeakerWidgetState.java")), java.nio.charset.StandardCharsets.UTF_8);
        int at = src.indexOf("public static void forget(");
        String forget = src.substring(at, src.indexOf("public static void stoppedOn(", at));
        assertTrue(forget, forget.contains("redrawIntent(context, widgetId, android.app.PendingIntent.FLAG_NO_CREATE)"));
        assertTrue(forget.contains("alarms.cancel(pi)"));
    }

    @Test public void aSecondTapOnABusyCardPlaysAnywayAndOnAStartingCardIsDropped() {
        assertTrue(SpeakerWidgetState.tapPlaysAnyway(Phase.BUSY));
        assertTrue(SpeakerWidgetState.tapPlaysAnyway(Phase.UNCHECKED));
        for (Phase p : new Phase[] { Phase.READY, Phase.STARTING, Phase.PLAYING, Phase.REFUSED, Phase.TIMEOUT, Phase.GONE }) {
            assertFalse(p.name(), SpeakerWidgetState.tapPlaysAnyway(p));
        }
        assertTrue(SpeakerWidgetState.repeatTap(Phase.STARTING));
        assertFalse(SpeakerWidgetState.repeatTap(Phase.PLAYING));
    }
}
