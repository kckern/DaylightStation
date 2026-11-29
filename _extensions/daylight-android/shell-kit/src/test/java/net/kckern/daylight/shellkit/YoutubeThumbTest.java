package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import java.util.List;
import org.junit.Test;

public class YoutubeThumbTest {
    private static final String HQ = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

    @Test public void maxresIsTriedFirstThenSdThenHq() {
        List<String> c = YoutubeThumb.candidates(HQ);
        assertEquals("https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg", c.get(0));
        assertEquals("https://i.ytimg.com/vi/dQw4w9WgXcQ/sddefault.jpg", c.get(1));
        assertEquals(HQ, c.get(2));
        assertEquals("https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg", YoutubeThumb.best("dQw4w9WgXcQ"));
    }

    @Test public void anyOtherAddressIsItselfAlone() {
        assertEquals(1, YoutubeThumb.candidates("https://h/p.jpg").size());
        assertEquals(0, YoutubeThumb.candidates(null).size());
        assertFalse(YoutubeThumb.isYtimg("http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"));
    }

    @Test public void aFourByThreeYtimgIsLetterboxedAndCropsToTheCentreSixteenByNine() {
        assertTrue(YoutubeThumb.letterboxed(HQ, 480, 360));
        assertFalse("true 16:9 is left alone", YoutubeThumb.letterboxed("https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg", 1280, 720));
        assertFalse("not ytimg", YoutubeThumb.letterboxed("https://h/p.jpg", 480, 360));
        int[] box = YoutubeThumb.centreSixteenByNine(480, 360);
        assertArrayEquals(new int[] { 0, 45, 480, 270 }, box);
    }
}
