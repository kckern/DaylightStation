package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PlaylistLinkTest {
    @Test public void aWatchLinkLosesListAndIndexWhateverTheOrder() {
        assertEquals("https://www.youtube.com/watch?v=abc123DEF45", PlaylistLink.strip("https://www.youtube.com/watch?v=abc123DEF45&list=PLxyz&index=3"));
        assertEquals("https://www.youtube.com/watch?v=abc123DEF45", PlaylistLink.strip("https://www.youtube.com/watch?list=PLxyz&index=3&v=abc123DEF45"));
        assertEquals("https://www.youtube.com/watch?v=abc123DEF45", PlaylistLink.strip("https://www.youtube.com/watch?index=3&v=abc123DEF45&list=PLxyz"));
    }

    @Test public void shortAndMobileAndMusicHostsAreYouTubeToo() {
        assertEquals("https://youtu.be/abc123DEF45", PlaylistLink.strip("https://youtu.be/abc123DEF45?list=PLxyz&index=2"));
        assertEquals("https://m.youtube.com/watch?v=abc123DEF45", PlaylistLink.strip("https://m.youtube.com/watch?v=abc123DEF45&list=PLxyz"));
        assertEquals("https://music.youtube.com/watch?v=abc123DEF45", PlaylistLink.strip("https://music.youtube.com/watch?v=abc123DEF45&list=PLxyz&index=1"));
    }

    @Test public void otherParametersAndTheFragmentStay() {
        assertEquals("https://www.youtube.com/watch?v=abc123DEF45&t=90s&si=zzz#frag",
                PlaylistLink.strip("https://www.youtube.com/watch?v=abc123DEF45&list=PLxyz&t=90s&index=4&si=zzz#frag"));
    }

    @Test public void theTextAroundTheLinkAndItsClosingPunctuationStay() {
        assertEquals("Watch this https://youtu.be/abc123DEF45, then that",
                PlaylistLink.strip("Watch this https://youtu.be/abc123DEF45?list=PLxyz, then that"));
        assertEquals("Look: https://youtu.be/abc123DEF45.", PlaylistLink.strip("Look: https://youtu.be/abc123DEF45?list=PLxyz&index=2."));
    }

    @Test public void aLinkWithNoPlaylistOrAnotherSiteIsUntouched() {
        assertEquals("https://youtu.be/abc123DEF45", PlaylistLink.strip("https://youtu.be/abc123DEF45"));
        assertEquals("https://example.com/a?list=1&index=2", PlaylistLink.strip("https://example.com/a?list=1&index=2"));
        assertEquals("no link here", PlaylistLink.strip("no link here"));
        assertEquals("", PlaylistLink.strip(null));
    }

    @Test public void aPlaylistPageLinkLosesItsListToo() {
        // The bare playlist page (youtube.com/playlist?list=) has no video to keep: it becomes the page with nothing.
        assertEquals("https://www.youtube.com/playlist", PlaylistLink.strip("https://www.youtube.com/playlist?list=PLxyz"));
    }

    @Test public void onlyTheFirstLinkIsChanged() {
        assertEquals("https://youtu.be/aaaaaaaaaaa https://youtu.be/bbbbbbbbbbb?list=PL1",
                PlaylistLink.strip("https://youtu.be/aaaaaaaaaaa?list=PL1 https://youtu.be/bbbbbbbbbbb?list=PL1"));
    }

    @Test public void inPlaylistIsTrueOnlyForAYouTubeLinkWithAList() {
        assertTrue(PlaylistLink.inPlaylist("https://www.youtube.com/watch?v=abc123DEF45&list=PLxyz"));
        assertTrue(PlaylistLink.inPlaylist("https://youtu.be/abc123DEF45?list=PLxyz&index=2"));
        assertFalse(PlaylistLink.inPlaylist("https://youtu.be/abc123DEF45"));
        assertFalse(PlaylistLink.inPlaylist("https://example.com/a?list=1"));
        assertFalse(PlaylistLink.inPlaylist("words only"));
    }
}
