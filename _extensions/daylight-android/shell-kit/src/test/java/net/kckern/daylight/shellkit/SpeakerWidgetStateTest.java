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
        assertEquals(Phase.PLAYING, SpeakerWidgetState.shown(Phase.PLAYING, T, T + 60 * 60_000));
        assertEquals(Phase.READY, SpeakerWidgetState.shown(Phase.PLAYING, T, T + SpeakerWidgetState.PLAYING_MAX_MS));
        assertEquals("gone stays until a tap checks again", Phase.GONE, SpeakerWidgetState.shown(Phase.GONE, T, T + 86_400_000L));
        assertEquals(-1, SpeakerWidgetState.nextChangeIn(Phase.PLAYING, T, T));
        assertEquals(Phase.READY, SpeakerWidgetState.shown(null, T, T));
    }

    @Test public void eachPhaseIsAPlainSentence() {
        String n = "Bedroom Bulb Speaker";
        assertEquals("", SpeakerWidgetState.words(Phase.READY, n, ""));
        assertEquals("Starting…", SpeakerWidgetState.words(Phase.STARTING, n, ""));
        assertEquals("Playing on Bedroom Bulb Speaker", SpeakerWidgetState.words(Phase.PLAYING, n, ""));
        assertEquals("Bedroom Bulb Speaker is already playing. Tap again to play this there.",
                SpeakerWidgetState.words(Phase.BUSY, n, ""));
        assertEquals("Couldn't check Bedroom Bulb Speaker. Tap again to play this there.",
                SpeakerWidgetState.words(Phase.UNCHECKED, n, ""));
        assertEquals("Bedroom Bulb Speaker is off.", SpeakerWidgetState.words(Phase.REFUSED, n, " Bedroom Bulb Speaker is off. "));
        assertEquals("Bedroom Bulb Speaker couldn't start it", SpeakerWidgetState.words(Phase.REFUSED, n, ""));
        assertEquals("Bedroom Bulb Speaker hasn't started playing", SpeakerWidgetState.words(Phase.TIMEOUT, n, ""));
        assertEquals("Bedroom Bulb Speaker isn't available any more. Choose another speaker for this widget.",
                SpeakerWidgetState.words(Phase.GONE, n, ""));
        assertEquals("The speaker hasn't started playing", SpeakerWidgetState.words(Phase.TIMEOUT, "", ""));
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
