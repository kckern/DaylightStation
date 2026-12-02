package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import androidx.media3.common.Player;

import org.junit.Test;

public class CarControlsTest {
    // Player.Commands is backed by SparseBooleanArray, a no-op stub on the JVM, so the
    // command set itself is checked on a device; the classification is checked here.
    @Test public void onlyTrackSkipsAreWithheldSoACarPutsTheSeekButtonsBesidePlay() {
        for (int skip : new int[] { Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM }) {
            assertTrue(CarControls.isTrackSkip(skip));
        }
        for (int kept : new int[] { Player.COMMAND_PLAY_PAUSE, Player.COMMAND_SEEK_BACK, Player.COMMAND_SEEK_FORWARD,
                Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_METADATA }) {
            assertFalse(CarControls.isTrackSkip(kept));
        }
    }

    @Test public void backAndForwardAreTheFirstTwoActionsThenNextAndStop() {
        assertEquals(CarControls.BACK_ACTION, CarControls.ACTIONS.get(0));
        assertEquals(CarControls.FORWARD_ACTION, CarControls.ACTIONS.get(1));
        assertEquals(CarControls.NEXT_ACTION, CarControls.ACTIONS.get(2));
        assertEquals(CarControls.STOP_ACTION, CarControls.ACTIONS.get(3));
        assertEquals(10_000, CarControls.SEEK_STEP_MS);
    }

    @Test public void longFormIsAListItemOrTwentyMinutes() {
        assertTrue(CarControls.longForm("talks", 72_000));          // a 72s prologue from Talks
        assertTrue(CarControls.longForm("scripture", 231_000));     // a 4-minute chapter
        assertTrue(CarControls.longForm("", 4_402_000));            // a lecture played on its own
        assertFalse(CarControls.longForm("", 324_000));             // an album track
        assertFalse(CarControls.longForm(null, 0));                 // unknown length, no list
        assertTrue(CarControls.longForm(null, CarControls.LONG_FORM_MS));
    }

    @Test public void aVideoIsNeverLongFormAudio() {
        assertFalse("a 2-hour film", CarControls.longForm(true, "", 2 * 60 * 60_000L));
        assertFalse("a film from a list", CarControls.longForm(true, "shows", 0));
        assertTrue("audio unchanged", CarControls.longForm(false, "", CarControls.LONG_FORM_MS));
    }

    /** A video of 23 minutes is not long-form audio: Next is a real next item, not a 10 s jump. */
    @Test public void aLongVideoKeepsItsRealNext() {
        assertFalse(CarControls.longForm(true, "", 23 * 60_000L));
        assertFalse(CarControls.longForm(true, "plex:700", 23 * 60_000L));
        assertTrue("its mp3 copy of the same minutes would be", CarControls.longForm(false, "", 23 * 60_000L));
    }

    @Test public void aShortPoemIsLongFormByItsTextKind() {
        assertTrue(CarControls.longForm(false, "poem", null, 63_000));
        assertTrue(CarControls.longForm(false, "talk", null, 63_000));
        assertTrue(CarControls.longForm(false, "scripture", "", 63_000));
        assertFalse("a hymn is music, even from a list", CarControls.longForm(false, "hymn", "text:hymn", 240_000));
        assertFalse(CarControls.longForm(true, "", null, 7_200_000));
        assertTrue("no text kind: the list and length rule", CarControls.longForm(false, "", "plex:700", 60_000));
        assertTrue(CarControls.longForm(false, null, null, 23 * 60_000L));
    }
}
