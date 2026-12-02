package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import java.util.Arrays;
import java.util.Collections;

import org.junit.Test;

import net.kckern.daylight.cap.mediaservice.shell.MediaKind.Action;
import net.kckern.daylight.cap.mediaservice.shell.MediaKind.RowAction;

public class MediaKindTest {
    /** The owner's report: an audiobook author with Play and Shuffle. An author page is about the author. */
    @Test public void anAuthorPageHasNoPlayOrShuffle() {
        MediaKind.ActionSet none = MediaKind.actions("author", false);
        assertNull(none.primary);
        assertTrue(none.secondary.isEmpty());
        assertTrue(none.overflow.isEmpty());
        MediaKind.ActionSet started = MediaKind.actions("author", true);
        assertEquals(Action.CONTINUE, started.primary);
        for (Action a : Action.values()) if (a != Action.CONTINUE) assertFalse(a + " on an author", started.has(a));
    }

    @Test public void aBookHasOnePrimaryAndSpokenWordIcons() {
        MediaKind.ActionSet book = MediaKind.actions("book", true);
        assertEquals(Action.RESUME, book.primary);
        assertEquals(Arrays.asList(Action.PLAY_ON, Action.KEEP, Action.SPEED, Action.CHAPTERS), book.secondary);
        assertEquals(Arrays.asList(Action.PLAY_FROM_START, Action.MARK_FINISHED), book.overflow);
        assertFalse(book.has(Action.SHUFFLE));
        assertFalse(book.has(Action.ADD_TO_PLAYLISTS));   // Your playlists is music only
    }

    @Test public void musicCollectionsShuffleAndCanJoinYourPlaylists() {
        for (String k : new String[] { "album", "playlist", "albums", "playlists" }) {
            MediaKind.ActionSet s = MediaKind.actions(k, false);
            assertEquals(Action.PLAY, s.primary);
            assertEquals(Arrays.asList(Action.SHUFFLE, Action.PLAY_ON, Action.KEEP), s.secondary);
            assertEquals(Collections.singletonList(Action.ADD_TO_PLAYLISTS), s.overflow);
        }
    }

    @Test public void aStationPlaysWholeWithoutShuffleOrRows() {
        MediaKind.ActionSet s = MediaKind.actions("station", false);
        assertEquals(Action.PLAY, s.primary);
        assertFalse(s.has(Action.SHUFFLE));
        assertFalse(MediaKind.listsRows("station"));
        assertEquals(MediaKind.Tap.NONE, MediaKind.rowTap("station", false, true));
        assertTrue(MediaKind.rowMenu("station").isEmpty());
    }

    @Test public void aMusicArtistOnlyShuffles() {
        MediaKind.ActionSet s = MediaKind.actions("artist", false);
        assertEquals(Action.SHUFFLE_ARTIST, s.primary);
        assertTrue(s.secondary.isEmpty());
        assertEquals(MediaKind.Tap.OPEN, MediaKind.rowTap("artist", true, false));
    }

    @Test public void aSeriesResumes() {
        MediaKind.ActionSet s = MediaKind.actions("series", false);
        assertEquals(Action.RESUME, s.primary);
        assertEquals(Arrays.asList(RowAction.MARK_WATCHED, RowAction.MARK_UNWATCHED), MediaKind.rowMenu("series"));
    }

    @Test public void neverMoreThanFourSecondaryActions() {
        for (String k : new String[] { "album", "playlist", "station", "artist", "author", "speaker", "book", "series" }) {
            for (boolean started : new boolean[] { true, false }) assertTrue(MediaKind.actions(k, started).secondary.size() <= MediaKind.MAX_SECONDARY);
        }
    }

    /** A book part's ⋮ has no Play next; a music track's has. */
    @Test public void rowMenusFollowTheKind() {
        assertEquals(Arrays.asList(RowAction.PLAY_FROM_HERE, RowAction.MARK_FINISHED_UP_TO_HERE), MediaKind.rowMenu("book"));
        assertFalse(MediaKind.rowMenu("book").contains(RowAction.PLAY_NEXT));
        assertEquals(Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.GO_TO_ALBUM, RowAction.GO_TO_ARTIST,
                RowAction.KEEP_TRACK, RowAction.KEEP_ALBUM), MediaKind.rowMenu("album"));
        assertTrue(MediaKind.searchRowMenu("track").contains(RowAction.KEEP_TRACK));
        assertFalse(MediaKind.rowMenu("book").contains(RowAction.KEEP_TRACK));
        assertTrue(MediaKind.rowMenu("author").isEmpty());
        assertTrue(MediaKind.searchRowMenu("part").isEmpty());
        assertTrue(MediaKind.searchRowMenu("lecture").isEmpty());
        assertTrue(MediaKind.searchRowMenu("track").contains(RowAction.PLAY_NEXT));
    }

    /** Now playing on a book: no shuffle, repeat, lyrics or crossfade; speed and ±30 s stay. */
    @Test public void nowPlayingControlsByKind() {
        MediaKind.Controls book = MediaKind.controls(true);
        assertFalse(book.shuffle);
        assertFalse(book.repeat);
        assertFalse(book.lyrics);
        assertFalse(book.crossfade);
        assertTrue(book.speed);
        assertTrue(book.jumps);
        MediaKind.Controls music = MediaKind.controls(false);
        assertTrue(music.shuffle && music.repeat && music.lyrics && music.crossfade);
    }

    /** A video is a third kind: no shuffle, repeat, lyrics or crossfade; speed and jumps stay. Never music, never "spoken". */
    @Test public void aVideoIsAThirdKind() {
        MediaKind.Controls video = MediaKind.controls(MediaKind.VIDEO);
        assertFalse(video.shuffle);
        assertFalse(video.repeat);
        assertFalse(video.lyrics);
        assertFalse(video.crossfade);
        assertTrue(video.speed);
        assertTrue(video.jumps);
        assertTrue(MediaKind.controls(MediaKind.SPOKEN).speed);
        assertTrue(MediaKind.controls(MediaKind.MUSIC).shuffle);
        assertFalse(MediaKind.spoken("video"));
    }

    @Test public void theKindComesFromTheVideoFlagNeverFromLength() {
        assertEquals("video", MediaKind.kindOf(true, false));
        assertEquals("video", MediaKind.kindOf(true, true));   // a resumable film is not "spoken"
        assertEquals("spoken", MediaKind.kindOf(false, true));
        assertEquals("music", MediaKind.kindOf(false, false));
    }

    @Test public void aVideoOffersNoKeep() {
        assertFalse(MediaKind.keepable(MediaKind.VIDEO));
        assertTrue(MediaKind.keepable(MediaKind.MUSIC));
        assertTrue(MediaKind.keepable(MediaKind.SPOKEN));
    }

    @Test public void childrenAndEdges() {
        assertEquals("speaker", MediaKind.childKind("library-talks", "c:plex:1"));
        assertEquals("series", MediaKind.childKind("speaker", "c:plex:2"));
        assertEquals("Last book", MediaKind.edgeWord("book", false));
        assertEquals("First author", MediaKind.edgeWord("author", true));
    }

    // ── video: movies, shows, seasons, episodes (Phase B1) ─────────────────────

    @Test public void aMovieOrEpisodePlaysOrResumesAndIsNeverShuffledOrKept() {
        for (String k : new String[] { "movie", "episode" }) {
            MediaKind.ActionSet fresh = MediaKind.actions(k, false);
            assertEquals(k, Action.PLAY, fresh.primary);
            assertEquals(k, Collections.singletonList(Action.PLAY_ON), fresh.secondary);
            assertEquals(k, Collections.singletonList(Action.MARK_FINISHED), fresh.overflow);
            MediaKind.ActionSet started = MediaKind.actions(k, true);
            assertEquals(k, Action.RESUME, started.primary);
            assertEquals(k, Arrays.asList(Action.PLAY_FROM_START, Action.MARK_FINISHED), started.overflow);
            for (MediaKind.ActionSet s : new MediaKind.ActionSet[] { fresh, started }) {
                assertFalse(k + " has no Shuffle", s.has(Action.SHUFFLE) || s.has(Action.SHUFFLE_ARTIST));
                assertFalse(k + " is never kept", s.has(Action.KEEP));
                assertFalse(k + " has no speed or chapters", s.has(Action.SPEED) || s.has(Action.CHAPTERS));
            }
        }
    }

    @Test public void aShowOrSeasonPlaysItsQueueInOrder() {
        for (String k : new String[] { "show", "season" }) {
            MediaKind.ActionSet s = MediaKind.actions(k, false);
            assertEquals(k, Action.PLAY, s.primary);
            assertEquals(k, Collections.singletonList(Action.PLAY_ON), s.secondary);
            assertFalse(k, s.has(Action.SHUFFLE) || s.has(Action.SHUFFLE_ARTIST) || s.has(Action.KEEP));
            assertTrue(k, s.overflow.isEmpty());
        }
    }

    @Test public void theVideoKindsArePagesAndNotSpokenWord() {
        for (String k : new String[] { "movie", "show", "season", "episode" }) {
            assertTrue(k, MediaKind.detail(k));
            assertTrue(k, MediaKind.isVideo(k));
            assertFalse(k, MediaKind.spoken(k));
            assertFalse(k, MediaKind.aboutPerson(k));
        }
        assertTrue(MediaKind.isVideo("library-movies"));
        assertTrue(MediaKind.isVideo("library-shows"));
        assertFalse(MediaKind.isVideo("book"));
        assertFalse(MediaKind.detail("library-movies"));
    }

    @Test public void aMovieOrEpisodePageListsNoRowsAndAShowOrSeasonDoes() {
        assertFalse(MediaKind.listsRows("movie"));
        assertFalse(MediaKind.listsRows("episode"));
        assertTrue(MediaKind.listsRows("show"));
        assertTrue(MediaKind.listsRows("season"));
    }

    @Test public void theVideoLevelsOpenTheNextKindDown() {
        assertEquals("movie", MediaKind.childKind("library-movies", "p:plex:1"));
        assertEquals("show", MediaKind.childKind("library-shows", "c:plex:2"));
        assertEquals("season", MediaKind.childKind("show", "c:plex:3"));
        assertEquals("episode", MediaKind.childKind("season", "p:plex:4|plex:3"));
    }

    @Test public void aVideoRowsSheetPlaysQueuesAndMarksButNeverShufflesOrKeeps() {
        assertEquals(Arrays.asList(RowAction.PLAY, RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON,
                RowAction.PLAY_FROM_START, RowAction.MARK_WATCHED, RowAction.MARK_UNWATCHED), MediaKind.videoRowMenu("movie"));
        assertEquals(MediaKind.videoRowMenu("movie"), MediaKind.videoRowMenu("episode"));
        for (String k : new String[] { "show", "season" }) {
            assertEquals(k, Arrays.asList(RowAction.PLAY, RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON), MediaKind.videoRowMenu(k));
        }
        for (String k : new String[] { "movie", "episode", "show", "season" }) {
            for (RowAction a : MediaKind.videoRowMenu(k)) assertFalse(k, a == RowAction.KEEP_TRACK || a == RowAction.KEEP_ALBUM);
        }
        assertTrue(MediaKind.videoRowMenu("album").isEmpty());
    }

    @Test public void everyVideoRowOpensItsPage() {
        for (String k : new String[] { "movie", "show", "season", "episode" }) assertEquals(MediaKind.Tap.OPEN, MediaKind.videoTap(k));
        assertEquals(MediaKind.Tap.NONE, MediaKind.videoTap("album"));
    }

    @Test public void aVideoIsNeverKeptOnThePhone() {
        assertFalse(MediaKind.keepable(MediaKind.VIDEO));
    }

    // ── text kinds (readalong spec 10.1, 10.3) ──

    @Test public void textKindsAreSpokenExceptHymns() {
        assertTrue(MediaKind.spoken("chapter")); assertTrue(MediaKind.spoken("verse"));
        assertTrue(MediaKind.spoken("poem")); assertTrue(MediaKind.spoken("lecture"));
        assertTrue(MediaKind.spoken("scripture-book"));
        assertFalse(MediaKind.spoken("hymn"));
        assertEquals(MediaKind.Tap.PLAY_FROM_HERE, MediaKind.rowTap("book", false, true));
        assertEquals("Last chapter", MediaKind.edgeWord("chapter", false));
        assertEquals("First poem", MediaKind.edgeWord("poem", true));
    }

    /** Home's speaker row (text:talk/speaker/<slug>) is a plain list of talks: no person page, no Continue. */
    @Test public void aTalkSpeakerIsAListOfTalksNotAPersonPage() {
        assertFalse(MediaKind.detail("talk-speaker"));
        assertFalse(MediaKind.aboutPerson("talk-speaker"));
        assertFalse(MediaKind.hasBooks("talk-speaker"));
        assertNull(MediaKind.actions("talk-speaker", true).primary);
        assertFalse(MediaKind.actions("talk-speaker", true).has(Action.CONTINUE));
        assertTrue(MediaKind.listsRows("talk-speaker"));
        assertTrue(MediaKind.spoken("talk-speaker"));
        assertEquals(MediaKind.Tap.PLAY_FROM_HERE, MediaKind.rowTap("talk-speaker", false, true));
        assertEquals("lecture", MediaKind.childKind("talk-speaker", "p:talk:ldsgc/ldsgc202510/13"));
        assertEquals("Last speaker", MediaKind.edgeWord("talk-speaker", false));
        assertTrue(MediaKind.searchRowMenu("talk-speaker", "talk").isEmpty());
        assertEquals("talk-speaker", MediaKind.normal("talk-speaker"));
    }

    @Test public void aTextSearchRowHoldsTheSpecsVerbs() {
        assertEquals(Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK, RowAction.KEEP_ALBUM, RowAction.GO_TO_ALBUM),
                MediaKind.searchRowMenu("chapter", "scripture"));
        assertEquals(Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.COPY, RowAction.GO_TO_ALBUM),
                MediaKind.searchRowMenu("verse", "scripture"));
        assertEquals(Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK, RowAction.GO_TO_ALBUM),
                MediaKind.searchRowMenu("lecture", "talk"));
        assertEquals(Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON, RowAction.KEEP_TRACK),
                MediaKind.searchRowMenu("hymn", "hymn"));
        assertEquals(Arrays.asList(RowAction.PLAY_ON, RowAction.KEEP_TRACK), MediaKind.searchRowMenu("poem", "poem"));
        // A Plex lecture still has none; a book or a speaker opens its page (no hold).
        assertTrue(MediaKind.searchRowMenu("lecture", "").isEmpty());
        assertTrue(MediaKind.searchRowMenu("lecture").isEmpty());
        assertTrue(MediaKind.searchRowMenu("scripture-book", "scripture").isEmpty());
        assertEquals(MediaKind.searchRowMenu("track"), MediaKind.searchRowMenu("track", ""));
    }

    @Test public void aTextLibraryCollectionIsAListPageNotAnAlbum() {
        assertEquals("collection", MediaKind.normal("collection"));
        assertFalse(MediaKind.detail("collection"));
        assertTrue(MediaKind.listsRows("collection"));
        assertEquals(MediaKind.Tap.OPEN, MediaKind.rowTap("collection", true, false));
        assertEquals(MediaKind.Tap.PLAY_FROM_HERE, MediaKind.rowTap("collection", false, true));
    }

    @Test public void aScriptureBookHasNoChaptersButtonItsGridIsTheChapters() {
        MediaKind.ActionSet text = MediaKind.actions("book", false, true);
        assertEquals(Action.PLAY, text.primary);
        assertEquals(Arrays.asList(Action.PLAY_ON, Action.KEEP, Action.SPEED), text.secondary);
        assertEquals(Action.RESUME, MediaKind.actions("book", true, true).primary);
        assertTrue("an audiobook keeps its chapters", MediaKind.actions("book", true, false).secondary.contains(Action.CHAPTERS));
        assertEquals(MediaKind.actions("series", false).secondary, MediaKind.actions("series", false, true).secondary);
    }

    @Test public void aTextRowOnItsPageHasTheSearchVerbsWithoutGoToAlbum() {
        assertEquals(Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON, RowAction.KEEP_TRACK), MediaKind.textRowMenu("hymn"));
        assertEquals(Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK), MediaKind.textRowMenu("lecture"));
        assertEquals(Arrays.asList(RowAction.PLAY_ON, RowAction.KEEP_TRACK), MediaKind.textRowMenu("poem"));
        assertTrue(MediaKind.textRowMenu("track").isEmpty());
    }

    @Test public void aScriptureBookFromSearchIsTheLibrarysBookPage() {
        assertEquals("book", MediaKind.normal("scripture-book"));
        assertTrue(MediaKind.detail("scripture-book"));
        assertTrue(ChapterGrid.isTextBook("c:text:scripture/bom/alma", "scripture-book"));
        assertEquals(MediaKind.actions("book", false, true).secondary, MediaKind.actions("scripture-book", false, true).secondary);
    }
}
