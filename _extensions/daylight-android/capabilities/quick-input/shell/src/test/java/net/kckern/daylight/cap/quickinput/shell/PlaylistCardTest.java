package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class PlaylistCardTest {
    @Test public void theSwitchStartsOnTheWholePlaylist() {
        assertEquals(PlaylistCard.Scope.WHOLE, PlaylistCard.defaultScope());
        assertEquals("Whole playlist", PlaylistCard.scopeWords(PlaylistCard.Scope.WHOLE));
        assertEquals("Just this video", PlaylistCard.scopeWords(PlaylistCard.Scope.JUST_THIS));
    }

    @Test public void aPlaylistsLineCountsItsVideos() {
        assertEquals("Playlist · 24 videos", PlaylistCard.playlistLine(24, false, null));
        assertEquals("Playlist · 1 video", PlaylistCard.playlistLine(1, false, null));
    }

    @Test public void aCappedPlaylistAddsTheBackendsNote() {
        assertEquals("Playlist · 50 videos\nPlaying the first 50", PlaylistCard.playlistLine(50, true, "Playing the first 50"));
        assertEquals("a note with nothing capped is left out", "Playlist · 50 videos", PlaylistCard.playlistLine(50, false, "Playing the first 50"));
    }

    @Test public void aVideoInAPlaylistSaysWhereFrom() {
        assertEquals("From Piano lessons · 24 videos", PlaylistCard.fromLine("Piano lessons", 24));
        assertEquals("From a playlist · 3 videos", PlaylistCard.fromLine("  ", 3));
    }
}
