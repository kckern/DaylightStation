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
}
