package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import org.junit.Test;

public class TrackRenditionTest {
    private static Track talk() {
        return new Track("talk:ldsgc/ldsgc202510/12", "https://h/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12",
                "Title", "Elder A", "October 2025", "https://h/art", "text:talk/ldsgc/ldsgc202510", 900_000, "p:1")
                .text("talk").picture();
    }

    @Test public void aTalksPictureIsSwappedForItsSoundAlone() {
        Track r = talk().withRendition();
        assertEquals("https://h/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12?stream=audio", r.url);
        assertFalse(r.picture);
        assertFalse(r.video);
        assertEquals("audio/mp4", r.mime);
        assertEquals("the same item, the same timeline", "talk:ldsgc/ldsgc202510/12", r.id);
        assertEquals("talk", r.textKind);
        assertTrue(r.longForm);
        assertEquals("text:talk/ldsgc/ldsgc202510", r.listId);
        assertEquals(900_000, r.durationMs);
        assertEquals("p:1", r.fileVersion);
    }

    @Test public void aQueryIsKeptAndTheRenditionIsAskedOnce() {
        Track t = new Track("talk:a/b/1", "https://h/s/1?t=x", "T", "", "", null, "", 0).text("talk").picture();
        assertEquals("https://h/s/1?t=x&stream=audio", t.withRendition().url);
        assertEquals("https://h/s/1?t=x&stream=audio", t.withRendition().withRendition().url);
    }

    @Test public void onlyATrackWithAPictureChanges() {
        Track song = new Track("plex:1", "https://h/a.mp3", "S", "", "", null, "", 0);
        assertSame(song, song.withRendition());
    }

    @Test public void aResolvedQueueSwapsItsTalksOnlyAndKeepsItsPlace() {
        Track song = new Track("plex:1", "https://h/a.mp3", "S", "", "", null, "", 0);
        Resolver.Resolved r = new Resolver.Resolved(java.util.Arrays.asList(song, talk()), 1, 42_000, true);
        Resolver.Resolved out = MediaServiceCapability.withRenditions(r);
        assertSame(song, out.tracks.get(0));
        assertTrue(out.tracks.get(1).url.endsWith("?stream=audio"));
        assertEquals(1, out.startIndex);
        assertEquals(42_000, out.startPositionMs);
        assertTrue(out.selectionResolved);
    }

    @Test public void aKeptTalkIsItsSoundAloneAndAnotherKeepsItsPicture() {
        Track kept = talk();
        Track other = new Track("talk:ldsgc/ldsgc202510/13", "https://h/s/talk/ldsgc/ldsgc202510/13", "T", "", "", null, "", 0)
                .text("talk").picture();
        Resolver.Resolved r = new Resolver.Resolved(java.util.Arrays.asList(kept, other), 0, 0, true);
        assertTrue(MediaServiceCapability.anyPicture(r));
        Resolver.Resolved out = MediaServiceCapability.withRenditions(r, t -> t.id.equals(kept.id));
        assertFalse(out.tracks.get(0).picture);
        assertTrue(out.tracks.get(0).url.endsWith("?stream=audio"));
        assertSame(other, out.tracks.get(1));
        Track song = new Track("plex:1", "https://h/a.mp3", "S", "", "", null, "", 0);
        assertFalse(MediaServiceCapability.anyPicture(new Resolver.Resolved(java.util.Arrays.asList(song), 0, 0, true)));
    }
}
