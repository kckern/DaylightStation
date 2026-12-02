package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.List;

public class QueueMapperTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private Backend backend;

    @Before public void setUp() throws Exception {
        CoreRuntime core = TestCore.create(tmp.newFolder());
        backend = Backend.from(core);
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @Test public void mapsAudioItemsAndLeavesUnknownKindsOut() throws Exception {
        JSONObject response = new JSONObject("{\"count\":2,\"items\":["
                + "{\"id\":\"plex:11\",\"contentId\":\"plex:11\",\"title\":\"So What\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/11\","
                + "\"mediaType\":\"audio\",\"duration\":545,\"thumbnail\":\"/api/v1/proxy/plex/thumb/11\","
                + "\"artist\":\"Miles Davis\",\"album\":\"Kind of Blue\",\"listId\":null},"
                + "{\"id\":\"plex:20\",\"contentId\":\"plex:20\",\"title\":\"A film\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/20\",\"mediaType\":\"dash_video\"}]}");
        List<Track> tracks = QueueMapper.fromQueue(response, backend, "daylight-phone");
        assertEquals(1, tracks.size());
        Track t = tracks.get(0);
        assertEquals("plex:11", t.id);
        assertEquals("the Plex stream URL names a session, as the web player's does",
                "https://kiosk.example/api/v1/proxy/plex/stream/11?session=daylight-phone", t.url);
        assertEquals(545_000, t.durationMs);
        assertEquals("Miles Davis", t.artist);
        assertEquals("Kind of Blue", t.album);
        assertEquals("", t.listId);
        assertEquals("https://kiosk.example/api/v1/proxy/plex/thumb/11", t.artUrl);
    }

    @Test public void aNonPlexStreamIsLeftAsItIs() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"readalong:talks/1\",\"title\":\"A talk\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/api/v1/stream/readalong/talks/1.mp3\",\"duration\":61.5}");
        Track t = QueueMapper.fromItem(item, backend, "daylight-phone");
        assertEquals("https://kiosk.example/api/v1/stream/readalong/talks/1.mp3", t.url);
        assertEquals(61_500, t.durationMs);
    }

    /** A play response has no top-level artist or album: they are the parent titles, or in its metadata. */
    @Test public void aPlayResponseUsesItsOwnFieldNames() throws Exception {
        JSONObject play = new JSONObject("{\"id\":\"plex:11\",\"assetId\":\"plex:11\",\"title\":\"So What\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/stream/11?session=x\",\"duration\":545,\"grandparentTitle\":\"Miles Davis\",\"parentTitle\":\"Kind of Blue\"}");
        Track t = QueueMapper.fromItem(play, backend, "s");
        assertEquals("plex:11", t.id);
        assertEquals("Miles Davis", t.artist);
        assertEquals("Kind of Blue", t.album);
        assertEquals("a session the backend already put there is not added twice",
                "https://kiosk.example/api/v1/proxy/plex/stream/11?session=x", t.url);

        JSONObject book = new JSONObject("{\"id\":\"abs:7\",\"title\":\"Chapter\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/abs/items/7/play\","
                + "\"metadata\":{\"author\":\"An Author\",\"artist\":\"A Narrator\",\"album\":\"A Book\"}}");
        assertEquals("A Narrator", QueueMapper.fromItem(book, backend, "s").artist);
        assertEquals("A Book", QueueMapper.fromItem(book, backend, "s").album);
    }

    @Test public void anItemWithNoUrlOrAUrlOnAnotherHostIsNotPlayable() throws Exception {
        assertNull(QueueMapper.fromItem(new JSONObject("{\"contentId\":\"x:1\",\"mediaType\":\"audio\",\"mediaUrl\":null}"), backend, "s"));
        assertNull(QueueMapper.fromItem(new JSONObject("{\"contentId\":\"x:1\",\"mediaType\":\"audio\",\"mediaUrl\":\"http://evil.example/a.mp3\"}"), backend, "s"));
        assertNull(QueueMapper.fromItem(new JSONObject("{\"contentId\":\"x:1\",\"mediaType\":\"audio\",\"mediaUrl\":\"https://kiosk.example.evil.example/a.mp3\"}"), backend, "s"));
        assertNull(QueueMapper.fromItem(new JSONObject("{\"contentId\":\"x:1\",\"mediaType\":\"audio\",\"mediaUrl\":\"//evil.example/a.mp3\"}"), backend, "s"));
        assertNull("an id that is not a content id cannot be reported on", QueueMapper.fromItem(
                new JSONObject("{\"contentId\":\"nope\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/1\"}"), backend, "s"));
        assertNull(QueueMapper.fromItem(new JSONObject("{\"contentId\":\"youtube:a\",\"mediaType\":\"webview\",\"mediaUrl\":\"https://video.example/embed/a\"}"), backend, "s"));
        assertNull(QueueMapper.fromItem(null, backend, "s"));
        assertTrue(QueueMapper.fromQueue(new JSONObject("{\"items\":[null,3,{}]}"), backend, "s").isEmpty());
        assertTrue(QueueMapper.fromQueue(new JSONObject("{}"), backend, "s").isEmpty());
    }

    @Test public void whereToResumeComesFromTheBackend() throws Exception {
        assertEquals("a play response says resume_position, in seconds", 120_000,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"duration\":3600,\"resumable\":true,\"resume_position\":120}")));
        assertEquals("a queue item says resumePosition", 90_000,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"duration\":3600,\"resumable\":true,\"resumePosition\":90}")));
        assertEquals("a queue item that is not resumable starts at the beginning", 0,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"duration\":3600,\"resumable\":false,\"resumePosition\":90}")));
        assertEquals("a Plex stream is sought by the player, offset= or not: its clock stays true", 120_000,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/api/v1/proxy/plex/stream/7?offset=120\",\"duration\":3600,\"resume_position\":120}")));
        assertEquals("another stream that starts at its offset is not sought again", 0,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7?offset=120\",\"duration\":3600,\"resume_position\":120}")));
        assertEquals("/api/v1/proxy/plex/stream/7?session=a", QueueMapper.withoutParam("/api/v1/proxy/plex/stream/7?offset=120&session=a", "offset"));
        assertEquals("/api/v1/proxy/plex/stream/7", QueueMapper.withoutParam("/api/v1/proxy/plex/stream/7?offset=120", "offset"));
        assertEquals("a position at or past the end is not one to resume at", 0,
                QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"duration\":100,\"resume_position\":100}")));
        assertEquals(0, QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"resume_position\":\"soon\"}")));
        assertEquals(0, QueueMapper.resumeMs(new JSONObject("{\"mediaUrl\":\"/s/7\",\"resume_position\":-4}")));
    }

    @Test public void aVideoItemCarriesItsKindAndTheHlsMime() throws Exception {
        JSONObject hls = new JSONObject("{\"contentId\":\"plex:30\",\"title\":\"A film\",\"mediaType\":\"hls_video\",\"format\":\"hls_video\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/stream/30?offset=600\",\"duration\":5400,\"resumable\":true,\"parentTitle\":\"Season 1\",\"grandparentTitle\":\"A Show\"}");
        Track t = QueueMapper.fromItem(hls, backend, "s");
        assertTrue(t.video);
        assertEquals("application/x-mpegURL", t.mime);
        assertEquals("hls_video", t.format);
        assertEquals("the phone seeks itself: offset= is dropped", "https://kiosk.example/api/v1/proxy/plex/stream/30?session=s", t.url);
        assertTrue(t.longForm);
        assertEquals(5_400_000, t.durationMs);
        JSONObject json = t.toJson();
        assertTrue(json.getBoolean("video"));
        assertEquals("application/x-mpegURL", json.getString("mime"));
        assertEquals("hls_video", json.getString("format"));
    }

    @Test public void aVideoWhoseOnlyFormatIsInItsMetadataStillGetsTheHlsMimeFromItsMediaType() throws Exception {
        // Not a share: no item.format, metadata.format says plain "video", the media type says HLS. HLS wins.
        Track t = QueueMapper.fromItem(new JSONObject("{\"contentId\":\"plex:33\",\"mediaType\":\"hls_video\","
                + "\"metadata\":{\"format\":\"video\"},\"mediaUrl\":\"/api/v1/proxy/plex/stream/33\"}"), backend, "s");
        assertEquals("hls_video", t.format);
        assertEquals("application/x-mpegURL", t.mime);
    }

    @Test public void aProgressiveVideoHasNoMimeAndAnAudioItemHasNoVideoKeys() throws Exception {
        Track mp4 = QueueMapper.fromItem(new JSONObject("{\"contentId\":\"plex:31\",\"mediaType\":\"video\",\"format\":\"video\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/library/parts/9/1/file.mp4\"}"), backend, "s");
        assertTrue(mp4.video);
        assertNull("progressive: let the player infer it from the URL", mp4.mime);
        assertFalse(mp4.toJson().has("mime"));
        Track song = QueueMapper.fromItem(new JSONObject("{\"contentId\":\"plex:32\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/32\"}"), backend, "s");
        assertFalse(song.video);
        assertFalse(song.toJson().has("video"));
    }

    @Test public void aMixedContainerKeepsBothAndAudioOnlyFiltersTheVideoOut() throws Exception {
        JSONObject response = new JSONObject("{\"items\":["
                + "{\"contentId\":\"plex:1\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/1\"},"
                + "{\"contentId\":\"plex:2\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/2\"},"
                + "{\"contentId\":\"plex:3\",\"mediaType\":\"video\",\"mediaUrl\":\"/s/3\"}]}");
        List<Track> all = QueueMapper.fromQueue(response, backend, "s");
        assertEquals(3, all.size());
        List<Track> audio = QueueMapper.fromAudioQueue(response, backend, "s");
        assertEquals("a kept collection and the car never get a video", 1, audio.size());
        assertEquals("plex:1", audio.get(0).id);
    }

    @Test public void aTextItemCarriesItsKind() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"readalong:scripture/bom/sebom/34541\",\"title\":\"Alma 32\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/api/v1/stream/readalong/scripture/bom/rex/34541\",\"duration\":635,\"metadata\":{\"textKind\":\"scripture\"}}");
        Track t = QueueMapper.fromItem(item, backend, "daylight-phone");
        assertEquals("scripture", t.textKind);
        assertFalse(t.picture);
        assertTrue("a chapter keeps its place and its order, whatever its length", t.longForm);
        assertEquals("scripture", t.toJson().getString("textKind"));
        assertFalse(t.toJson().has("picture"));
    }

    @Test public void aTalkIsSpokenWithAPictureNotAVideo() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"talk:ldsgc/ldsgc202510/12\",\"title\":\"Blessed Are the Peacemakers\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12\",\"duration\":796,"
                + "\"metadata\":{\"textKind\":\"talk\",\"picture\":true,\"speaker\":\"Elder Gary E. Stevenson\"}}");
        Track t = QueueMapper.fromItem(item, backend, "daylight-phone");
        assertNotNull(t);
        assertFalse(t.video);
        assertTrue(t.picture);
        assertTrue(t.longForm);
        assertEquals("talk", t.textKind);
        assertEquals("video/mp4", t.mime);
        assertEquals("", t.format);
        assertEquals("Elder Gary E. Stevenson", t.artist);
        JSONObject j = t.toJson();
        assertTrue(j.getBoolean("picture"));
        assertEquals("talk", j.getString("textKind"));
        assertFalse(j.has("video"));
    }

    @Test public void aHymnIsTextButNotLongFormByItsKind() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"singalong:hymn/5\",\"title\":\"High on the Mountain Top\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/api/v1/stream/singalong/hymn/5\",\"duration\":140,\"metadata\":{\"textKind\":\"hymn\"}}");
        Track t = QueueMapper.fromItem(item, backend, "daylight-phone");
        assertEquals("hymn", t.textKind);
        assertFalse(t.longForm);
    }

    @Test public void anUnknownTextKindIsNotCarriedAndNothingIsInferred() throws Exception {
        JSONObject odd = new JSONObject("{\"contentId\":\"readalong:x/1\",\"title\":\"X\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/x.mp3\",\"duration\":60,\"metadata\":{\"textKind\":\"comic\"}}");
        assertEquals("", QueueMapper.fromItem(odd, backend, "s").textKind);
        JSONObject plain = new JSONObject("{\"contentId\":\"talk:ldsgc/ldsgc202510/12\",\"title\":\"T\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/x.mp4\",\"duration\":60}");
        Track t = QueueMapper.fromItem(plain, backend, "s");
        assertEquals("no kind from an id prefix", "", t.textKind);
        assertTrue("without picture:true it is a video", t.video);
        assertFalse(t.picture);
    }

    @Test public void anAudioOnlyQueueKeepsATalk() throws Exception {
        JSONObject q = new JSONObject().put("items", new JSONArray().put(new JSONObject("{\"contentId\":\"talk:a/b/1\",\"title\":\"T\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/x.mp4\",\"duration\":60,\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}")));
        List<Track> kept = QueueMapper.fromAudioQueue(q, backend, "daylight-phone");
        assertEquals(1, kept.size());
        assertTrue(kept.get(0).picture);
    }

    @Test public void anotherIdKeepsTheTextKindAndThePicture() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"talk:a/b/1\",\"title\":\"T\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/x.mp4\",\"duration\":60,\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}");
        Track t = QueueMapper.fromItem(item, backend, "s").withId("talk:a/b/2");
        assertEquals("talk", t.textKind);
        assertTrue(t.picture);
        assertFalse(t.video);
        assertEquals("video/mp4", t.mime);
    }

    @Test public void aKeptTrackReadBackKeepsItsTextKindAndPicture() throws Exception {
        JSONObject item = new JSONObject("{\"contentId\":\"talk:a/b/1\",\"title\":\"T\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/x.mp4\",\"duration\":60,\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}");
        Track back = Offline.tracks(new JSONArray().put(QueueMapper.fromItem(item, backend, "s").toJson())).get(0);
        assertEquals("talk", back.textKind);
        assertTrue(back.picture);
        assertTrue(back.longForm);
        assertFalse(back.video);
    }

    @Test public void aKeptCollectionsRowsIncludeATalkButNotAVideo() throws Exception {
        JSONObject q = new JSONObject().put("items", new JSONArray()
                .put(new JSONObject("{\"contentId\":\"talk:a/b/1\",\"title\":\"A talk\",\"mediaType\":\"video\",\"mediaUrl\":\"/x.mp4\","
                        + "\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}"))
                .put(new JSONObject("{\"contentId\":\"plex:9\",\"title\":\"A film\",\"mediaType\":\"video\",\"mediaUrl\":\"/y\"}"))
                .put(new JSONObject("{\"contentId\":\"plex:8\",\"title\":\"A clip\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/z\","
                        + "\"metadata\":{\"picture\":true}}"))
                .put(new JSONObject("{\"contentId\":\"plex:7\",\"title\":\"A song\",\"mediaType\":\"audio\",\"mediaUrl\":\"/w\"}")));
        List<MediaNode> rows = BrowseTree.fromAudioQueue(q, "text:talk/ldsgc/x", 0, 50, backend);
        assertEquals(2, rows.size());
        assertEquals("A talk", rows.get(0).title);
        assertEquals("A song", rows.get(1).title);
    }
    @Test public void aResumedItemCarriesWhenItsPlaceWasHeard() throws Exception {
        long at = java.time.OffsetDateTime.parse("2026-11-26T21:15:00-08:00").toInstant().toEpochMilli();
        Track queued = QueueMapper.fromItem(new JSONObject("{\"contentId\":\"readalong:scripture/bom/sebom/1\",\"title\":\"Alma 32\","
                + "\"mediaType\":\"audio\",\"mediaUrl\":\"/s/1\",\"duration\":600,\"resumable\":true,\"resumePosition\":240,"
                + "\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\",\"metadata\":{\"textKind\":\"scripture\"}}"), backend, "s");
        assertEquals("a queue item's lastPlayedAt, as epoch ms", at, queued.lastPlayedAtMs);
        Track played = QueueMapper.fromItem(new JSONObject("{\"id\":\"readalong:scripture/bom/sebom/1\",\"title\":\"Alma 32\","
                + "\"mediaType\":\"audio\",\"mediaUrl\":\"/s/1\",\"duration\":600,\"resumable\":true,\"resume_position\":240,"
                + "\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\"}"), backend, "s");
        assertEquals("a play response's too", at, played.lastPlayedAtMs);
        assertEquals("kept across another form", at, played.withId("readalong:scripture/bom/sebom/1").lastPlayedAtMs);
        assertEquals(at, played.toJson().getLong("lastPlayedAtMs"));
    }

    @Test public void noPlaceOrNoTimeOrNonsenseMeansNoLastPlayed() throws Exception {
        String base = "{\"contentId\":\"plex:7\",\"title\":\"T\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/7\",\"duration\":600,\"resumable\":true";
        assertEquals("no resume position", 0, QueueMapper.fromItem(new JSONObject(base
                + ",\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\"}"), backend, "s").lastPlayedAtMs);
        assertEquals("no time", 0, QueueMapper.fromItem(new JSONObject(base + ",\"resumePosition\":90}"), backend, "s").lastPlayedAtMs);
        assertEquals("not a time", 0, QueueMapper.fromItem(new JSONObject(base
                + ",\"resumePosition\":90,\"lastPlayedAt\":\"yesterday\"}"), backend, "s").lastPlayedAtMs);
        Track none = QueueMapper.fromItem(new JSONObject(base + ",\"resumePosition\":90}"), backend, "s");
        assertFalse("left out of the answer", none.toJson().has("lastPlayedAtMs"));
    }
    /** A queue item whose source said resume:false starts at 0, as on the web: no place, no time, no step back. */
    @Test public void resumeFalseStartsAtTheBeginning() throws Exception {
        String base = "{\"contentId\":\"plex:7\",\"title\":\"T\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/7\",\"duration\":1800,"
                + "\"resumable\":true,\"resumePosition\":900,\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\"";
        JSONObject off = new JSONObject(base + ",\"resume\":false}");
        assertEquals(0, QueueMapper.resumeMs(off));
        assertEquals(0, QueueMapper.fromItem(off, backend, "s").lastPlayedAtMs);
        JSONObject on = new JSONObject(base + ",\"resume\":true}");
        assertEquals(900_000, QueueMapper.resumeMs(on));
        assertTrue(QueueMapper.fromItem(on, backend, "s").lastPlayedAtMs > 0);
        JSONObject unsaid = new JSONObject(base + "}");
        assertEquals(900_000, QueueMapper.resumeMs(unsaid));
        assertTrue(QueueMapper.fromItem(unsaid, backend, "s").lastPlayedAtMs > 0);
    }

    @Test public void aCopyIsTheSameTrackApart() throws Exception {
        Track t = QueueMapper.fromItem(new JSONObject("{\"contentId\":\"talk:ldsgc/x/1\",\"title\":\"T\",\"mediaType\":\"video\","
                + "\"mediaUrl\":\"/s/1\",\"duration\":900,\"resumable\":true,\"resumePosition\":90,"
                + "\"lastPlayedAt\":\"2026-11-26T21:15:00-08:00\",\"metadata\":{\"textKind\":\"talk\",\"picture\":true}}"), backend, "s");
        Track c = t.copy();
        assertNotSame(t, c);
        assertEquals(t.toJson().toString(), c.toJson().toString());
        c.lastPlayedAtMs = 1;
        assertTrue(t.lastPlayedAtMs > 1);
    }
}
