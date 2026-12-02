package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class LibraryKindsTest {
    @Test public void aPlexSectionTypeNamesItsVideoKind() {
        assertEquals("movies", LibraryKinds.ofSectionType("movie"));
        assertEquals("shows", LibraryKinds.ofSectionType("show"));
    }

    @Test public void otherSectionTypesAreIgnored() {
        assertNull(LibraryKinds.ofSectionType("artist"));
        assertNull(LibraryKinds.ofSectionType("photo"));
        assertNull(LibraryKinds.ofSectionType(""));
        assertNull(LibraryKinds.ofSectionType(null));
        assertNull(LibraryKinds.ofSectionType("Movie "));
    }

    @Test public void thePhoneShowsEveryKindAndTheCarOnlyAudio() {
        for (String kind : new String[] { "music", "books", "talks", "movies", "shows" }) assertTrue(kind, LibraryKinds.visibleIn("phone", kind));
        for (String kind : new String[] { "music", "books", "talks" }) assertTrue(kind, LibraryKinds.visibleIn("car", kind));
        assertFalse(LibraryKinds.visibleIn("car", "movies"));
        assertFalse(LibraryKinds.visibleIn("car", "shows"));
    }

    /** Scripture, talks, hymns and poems are audio: every surface lists them (readalong spec 10.7, B17); a film or a show never in the car. */
    @Test public void theTextKindsAreAudioOnEverySurface() {
        for (String kind : new String[] { "chapter", "verse", "lecture", "hymn", "poem", "scripture-book" }) {
            assertTrue(kind, LibraryKinds.visibleIn("car", kind));
            assertTrue(kind, LibraryKinds.visibleIn("phone", kind));
            assertTrue(kind, LibraryKinds.visibleIn(null, kind));
        }
        for (String kind : new String[] { "movie", "show", "season", "episode" }) {
            assertFalse(kind, LibraryKinds.visibleIn("car", kind));
            assertTrue(kind, LibraryKinds.visibleIn("phone", kind));
        }
    }

    @Test public void anUnknownSurfaceIsTreatedAsTheCar() {
        assertFalse("never show video where the surface is not known", LibraryKinds.visibleIn("watch", "movies"));
        assertFalse(LibraryKinds.visibleIn(null, "shows"));
        assertTrue(LibraryKinds.visibleIn(null, "music"));
    }

    @Test public void theLibraryTagsOfTheVideoKinds() {
        assertEquals("library-movies", LibraryKinds.libraryTag("movies"));
        assertEquals("library-shows", LibraryKinds.libraryTag("shows"));
        assertEquals("library", LibraryKinds.libraryTag("music"));
        assertTrue(LibraryKinds.isVideo("movies"));
        assertFalse(LibraryKinds.isVideo("books"));
    }

    @Test public void homesAudioKindsNeverBecomeVideoKinds() throws Exception {
        LibraryKinds k = LibraryKinds.of(new org.json.JSONObject().put("items", new org.json.JSONArray()
                .put(new org.json.JSONObject().put("id", "plex:library/sections/9/all").put("title", "Films").put("kind", "movies"))));
        assertEquals("a video word in the audio-libraries answer is not a kind of audio library", "music", k.of("Films", "9"));
    }
}
