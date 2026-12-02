package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class ChromeTest {
    @Test public void musicHasTheWholeStage() {
        assertTrue(Chrome.showsWave(MediaKind.MUSIC));
        assertTrue(Chrome.showsLyrics(MediaKind.MUSIC));
        assertTrue(Chrome.showsQuality(MediaKind.MUSIC));
        assertTrue(Chrome.swipeSkips(MediaKind.MUSIC));
    }

    @Test public void spokenWordKeepsItsBarAndSwipeButNoLyricsOrQuality() {
        assertTrue(Chrome.showsWave(MediaKind.SPOKEN));
        assertFalse(Chrome.showsLyrics(MediaKind.SPOKEN));
        assertFalse(Chrome.showsQuality(MediaKind.SPOKEN));
        assertTrue(Chrome.swipeSkips(MediaKind.SPOKEN));
    }

    @Test public void aVideoHasNoWaveLyricsQualityOrSwipeToSkip() {
        assertFalse(Chrome.showsWave(MediaKind.VIDEO));
        assertFalse(Chrome.showsLyrics(MediaKind.VIDEO));
        assertFalse(Chrome.showsQuality(MediaKind.VIDEO));
        assertFalse(Chrome.swipeSkips(MediaKind.VIDEO));
    }

    @Test public void onlyAnAudioItemIsAskedForItsLevelsAndLyrics() {
        assertTrue(Chrome.asksDetail(MediaKind.MUSIC));
        assertTrue(Chrome.asksDetail(MediaKind.SPOKEN));
        assertFalse(Chrome.asksDetail(MediaKind.VIDEO));
        assertFalse(Chrome.asksChapters(MediaKind.VIDEO));
        assertTrue(Chrome.asksChapters(MediaKind.SPOKEN));
    }

    /** The detail requests (waveform, lyrics, chapters) are not made at open when the tapped item is known to be a video. */
    @Test public void aKnownVideoStartAsksForNoDetail() {
        assertFalse(Chrome.asksDetail(MediaKind.MUSIC, true));
        assertFalse(Chrome.asksChapters(MediaKind.MUSIC, true));
        assertTrue(Chrome.asksDetail(MediaKind.MUSIC, false));
        assertFalse(Chrome.asksDetail(MediaKind.VIDEO, false));
        assertTrue(Chrome.asksChapters(MediaKind.SPOKEN, false));
    }

    @Test public void aTalkIsNeverAskedForItsWaveformOrLevel() {
        assertTrue(Chrome.asksLevels(MediaKind.SPOKEN, false, false, "scripture"));
        assertFalse(Chrome.asksLevels(MediaKind.SPOKEN, false, true, "talk"));    // the mp4
        assertFalse(Chrome.asksLevels(MediaKind.SPOKEN, false, false, "talk"));   // its sound-only rendition
        assertFalse(Chrome.asksLevels(MediaKind.SPOKEN, false, true, ""));
        assertFalse(Chrome.asksLevels(MediaKind.VIDEO, false, false, ""));
        assertTrue(Chrome.asksLevel(false, ""));
        assertTrue(Chrome.asksLevel(false, "hymn"));
        assertFalse(Chrome.asksLevel(true, ""));
        assertFalse(Chrome.asksLevel(false, "talk"));
    }
}
