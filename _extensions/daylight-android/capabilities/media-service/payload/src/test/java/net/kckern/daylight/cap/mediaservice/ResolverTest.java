package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.Arrays;
import java.util.Collections;

public class ResolverTest {
    private static final String ALBUM = "{\"items\":["
            + "{\"contentId\":\"plex:11\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/11\",\"duration\":100},"
            + "{\"contentId\":\"plex:12\",\"title\":\"Two\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/12\",\"duration\":100}]}";
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private Backend backend;
    private final FakeMediaApi api = new FakeMediaApi();

    @Before public void setUp() throws Exception {
        CoreRuntime core = TestCore.create(tmp.newFolder());
        backend = Backend.from(core);
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
        api.responses.put("queue plex:10", ALBUM);
    }

    private Resolver.Resolved resolve(String... ids) throws Exception {
        return Resolver.resolve(Arrays.asList(ids), -1, false, api, backend, "s");
    }

    @Test public void aContainerResolvesToItsWholeQueue() throws Exception {
        Resolver.Resolved r = resolve("c:plex:10");
        assertEquals(2, r.tracks.size());
        assertEquals(0, r.startIndex);
        assertEquals(0, r.startPositionMs);
        assertEquals("a later page of a container is still that container", 2, resolve("m:50|plex:10").tracks.size());
    }

    @Test public void aLeafInAContainerQueuesTheContainerAndStartsAtTheLeaf() throws Exception {
        Resolver.Resolved r = resolve("p:plex:12|plex:10");
        assertEquals(2, r.tracks.size());
        assertEquals(1, r.startIndex);
        assertEquals(Collections.singletonList("queue plex:10"), api.calls);
    }

    @Test public void aLeafInAnAudiobookResumesWhereTheBackendSays() throws Exception {
        api.responses.put("queue abs:1", "{\"items\":["
                + "{\"contentId\":\"abs:1/a\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/a\",\"duration\":1000},"
                + "{\"contentId\":\"abs:1/b\",\"title\":\"Two\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/b\",\"duration\":1000,\"resumable\":true,\"resumePosition\":250}]}");
        Resolver.Resolved r = resolve("p:abs:1/b|abs:1");
        assertEquals(1, r.startIndex);
        assertEquals(250_000, r.startPositionMs);
    }

    // A book (an ordered work) is answered in its own order with startIndex: the part
    // in progress, at its place. Before 2026-11-26 the backend put that part first.
    private static final String BOOK = "{\"startIndex\":2,\"items\":["
            + "{\"contentId\":\"plex:21\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/21\",\"duration\":1800,\"resumable\":true,\"resumePosition\":948},"
            + "{\"contentId\":\"plex:v\",\"title\":\"A video\",\"mediaType\":\"dash_video\",\"mediaUrl\":\"/v\"},"
            + "{\"contentId\":\"plex:22\",\"title\":\"Two\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/22\",\"duration\":1800,\"resumable\":true,\"resumePosition\":600},"
            + "{\"contentId\":\"plex:23\",\"title\":\"Three\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/23\",\"duration\":1800,\"resumable\":true}]}";

    @Test public void aBookStartsAtTheStartTheBackendNamesAtItsPlace() throws Exception {
        api.responses.put("queue plex:20", BOOK);
        Resolver.Resolved r = resolve("c:plex:20");
        assertEquals("the book keeps its order", Arrays.asList("plex:21", "plex:22", "plex:23"), ids(r));
        assertEquals("startIndex is found by id: the video in between is not a track", 1, r.startIndex);
        assertEquals(600_000, r.startPositionMs);
    }

    @Test public void aBookStartsAtItsStartEvenWhenShuffleIsAsked() throws Exception {
        api.responses.put("queue plex:20", BOOK);
        Resolver.Resolved r = Resolver.resolve(Collections.singletonList("c:plex:20"), -1, false, api, backend, "s", true);
        assertEquals("the backend ignores shuffle for a book", Arrays.asList("plex:21", "plex:22", "plex:23"), ids(r));
        assertEquals(1, r.startIndex);
        assertEquals(600_000, r.startPositionMs);
    }

    @Test public void aQueueWithoutStartIndexStartsAtItsFirstItemAsBefore() throws Exception {
        api.responses.put("queue plex:20", BOOK.replace("\"startIndex\":2,", ""));
        Resolver.Resolved r = resolve("c:plex:20");
        assertEquals(0, r.startIndex);
        assertEquals("an older backend put the part in progress first", 948_000, r.startPositionMs);
    }

    @Test public void aStartIndexThatNamesNoTrackFallsBackToTheFirst() throws Exception {
        api.responses.put("queue plex:20", BOOK.replace("\"startIndex\":2,", "\"startIndex\":1,"));
        assertEquals(0, resolve("c:plex:20").startIndex);
        api.responses.put("queue plex:20", BOOK.replace("\"startIndex\":2,", "\"startIndex\":9,"));
        assertEquals(0, resolve("c:plex:20").startIndex);
    }

    private static java.util.List<String> ids(Resolver.Resolved r) {
        java.util.List<String> out = new java.util.ArrayList<>();
        for (Track t : r.tracks) out.add(t.id);
        return out;
    }

    @Test public void aLeafThatIsNotInItsContainersQueuePlaysAlone() throws Exception {
        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"title\":\"Loose\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/99\",\"duration\":60}");
        Resolver.Resolved r = resolve("p:plex:99|plex:10");
        assertEquals(1, r.tracks.size());
        assertEquals("plex:99", r.tracks.get(0).id);
    }

    @Test public void aLoneLeafResolvesThroughPlayAndResumes() throws Exception {
        api.responses.put("play abs:7", "{\"id\":\"abs:7\",\"title\":\"Chapter\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/7\",\"duration\":3600,"
                + "\"resumable\":true,\"resume_position\":120}");
        Resolver.Resolved r = resolve("p:abs:7");
        assertEquals(1, r.tracks.size());
        assertEquals(120_000, r.startPositionMs);
    }

    /** The play route answers a container with its first playable item; the id in the answer then differs. */
    @Test public void aLoneIdThatTurnsOutToBeAContainerIsQueuedWhole() throws Exception {
        api.responses.put("play plex:10", "{\"id\":\"plex:11\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/11\",\"duration\":100}");
        Resolver.Resolved r = resolve("p:plex:10");
        assertEquals(2, r.tracks.size());
        assertEquals(Arrays.asList("play plex:10", "queue plex:10"), api.calls);
    }

    @Test public void severalIdsAreQueuedInOrder() throws Exception {
        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"title\":\"Loose\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/99\",\"duration\":60,\"resume_position\":30,\"resumable\":true}");
        Resolver.Resolved r = resolve("p:plex:99", "c:plex:10");
        assertEquals(3, r.tracks.size());
        assertEquals("plex:99", r.tracks.get(0).id);
        assertEquals("a resume point belongs to a single request", 0, r.startPositionMs);
    }

    @Test public void theSelectedInputStartsAfterEarlierExpandedTracks() throws Exception {
        api.responses.put("play plex:99", "{\"id\":\"plex:99\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/99\","
                + "\"duration\":60,\"resume_position\":30,\"resumable\":true}");
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("c:plex:10", "p:plex:99"), 1, false, api, backend, "s");
        assertEquals(2, r.startIndex);
        assertEquals("plex:99", r.tracks.get(r.startIndex).id);
        assertEquals(0, r.startPositionMs);
    }

    @Test public void anUnsupportedKindOrAnUnknownIdIsRefusedWithAReason() throws Exception {
        api.responses.put("play plex:20", "{\"id\":\"plex:20\",\"mediaType\":\"dash_video\",\"mediaUrl\":\"/s/20\"}");
        try { resolve("p:plex:20"); fail(); }
        catch (IllegalArgumentException e) { assertEquals("nothing here plays", e.getMessage()); }
        for (String bad : new String[] { "x:plex:20", "root", "recent", "catalog", "https://evil.example/a.mp3", null }) {
            try { resolve(bad); fail("accepted " + bad); }
            catch (IllegalArgumentException e) { assertEquals("unknown media id", e.getMessage()); }
        }
        try { resolve(); fail(); } catch (IllegalArgumentException e) { assertEquals("unknown media id", e.getMessage()); }
    }

    @Test public void anIdTheBackendDoesNotKnowIsRefusedAndNothingIsPlayed() throws Exception {
        try { resolve("p:plex:404"); fail(); }
        catch (MediaApi.Refused e) { assertEquals(404, e.status); }
    }

    @Test public void aRequestIsBoundedInIdsAndInTracks() throws Exception {
        String[] many = new String[Resolver.MAX_IDS + 1];
        Arrays.fill(many, "c:plex:10");
        try { resolve(many); fail(); } catch (IllegalArgumentException e) { assertEquals("too many media ids", e.getMessage()); }

        StringBuilder big = new StringBuilder("{\"items\":[");
        for (int i = 0; i < Resolver.MAX_TRACKS + 50; i++) {
            if (i > 0) big.append(',');
            big.append("{\"contentId\":\"plex:").append(1000 + i).append("\",\"title\":\"T\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/").append(i).append("\"}");
        }
        api.responses.put("queue plex:77", big.append("]}").toString());
        assertEquals(Resolver.MAX_TRACKS, resolve("c:plex:77").tracks.size());
        Resolver.Resolved selected = Resolver.resolve(Arrays.asList("c:plex:77", "c:plex:10"), 1, false, api, backend, "s");
        assertEquals(Resolver.MAX_TRACKS, selected.tracks.size());
        assertEquals("plex:11", selected.tracks.get(selected.startIndex).id);
        assertEquals("the item that was asked for is kept when the queue is cut", "plex:" + (1000 + Resolver.MAX_TRACKS + 10),
                resolve("p:plex:" + (1000 + Resolver.MAX_TRACKS + 10) + "|plex:77").tracks
                        .get(resolve("p:plex:" + (1000 + Resolver.MAX_TRACKS + 10) + "|plex:77").startIndex).id);
    }

    private static final String SEASON = "{\"items\":["
            + "{\"contentId\":\"plex:41\",\"title\":\"E1\",\"mediaType\":\"hls_video\",\"format\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/41\",\"duration\":1500,\"resumable\":true},"
            + "{\"contentId\":\"plex:42\",\"title\":\"E2\",\"mediaType\":\"hls_video\",\"format\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/42\",\"duration\":1500,\"resumable\":true}]}";

    @Test public void aMovieIdResolvesThroughPlayAsAVideoTrack() throws Exception {
        api.responses.put("play plex:50", "{\"id\":\"plex:50\",\"title\":\"A film\",\"mediaType\":\"hls_video\",\"format\":\"hls_video\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/stream/50?offset=300\",\"duration\":5400,\"resumable\":true,\"resume_position\":300}");
        Resolver.Resolved r = resolve("p:plex:50");
        assertEquals(1, r.tracks.size());
        assertTrue(r.tracks.get(0).video);
        assertEquals("the phone seeks itself", 300_000, r.startPositionMs);
    }

    @Test public void aShowResolvesToItsEpisodesWhenTheAudioOnlyQueueIsEmpty() throws Exception {
        api.responses.put("queue plex:60", "{\"items\":[]}");
        api.responses.put("queueUnfiltered plex:60", SEASON);
        Resolver.Resolved r = resolve("c:plex:60");
        assertEquals(Arrays.asList("plex:41", "plex:42"), ids(r));
        assertTrue(r.tracks.get(0).video);
        assertEquals("the audio-only profile is asked first, as before", Arrays.asList("queue plex:60", "queueUnfiltered plex:60"), api.calls);
    }

    @Test public void aShowTheBackendRefusesAsAudioIsStillTriedAsVideo() throws Exception {
        // the audio-only route answers 404 for a container with nothing audible (no response set); the unfiltered one has it
        api.responses.put("queueUnfiltered plex:61", SEASON);
        assertEquals(2, resolve("c:plex:61").tracks.size());
    }

    @Test public void audioIsNeverAskedUnfilteredWhenTheAudioOnlyQueueHasTracks() throws Exception {
        resolve("c:plex:10");
        assertEquals(Collections.singletonList("queue plex:10"), api.calls);
    }

    @Test public void aLongPlayResponseThatIsAContainerIsQueuedAsVideoToo() throws Exception {
        api.responses.put("play plex:62", "{\"id\":\"plex:41\",\"title\":\"E1\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/41\"}");
        api.responses.put("queue plex:62", "{\"items\":[]}");
        api.responses.put("queueUnfiltered plex:62", SEASON);
        Resolver.Resolved r = resolve("p:plex:62");
        assertEquals(Arrays.asList("plex:41", "plex:42"), ids(r));
    }

    private static final String MIXED = "{\"items\":["
            + "{\"contentId\":\"plex:71\",\"title\":\"Song\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/71\",\"duration\":100},"
            + "{\"contentId\":\"plex:72\",\"title\":\"Clip\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/72\",\"duration\":60}]}";

    @Test public void anAudioOnlyAnswerThatCarriesAVideoDoesNotQueueIt() throws Exception {
        api.responses.put("queue plex:70", MIXED);
        Resolver.Resolved r = resolve("c:plex:70");
        assertEquals(Arrays.asList("plex:71"), ids(r));
        assertFalse(r.tracks.get(0).video);
        assertEquals(Collections.singletonList("queue plex:70"), api.calls);
    }

    @Test public void anAudioOnlyAnswerOfOnlyVideoFallsThroughToTheUnfilteredQueue() throws Exception {
        api.responses.put("queue plex:73", "{\"items\":[{\"contentId\":\"plex:72\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/api/v1/proxy/plex/stream/72\"}]}");
        api.responses.put("queueUnfiltered plex:73", SEASON);
        Resolver.Resolved r = resolve("c:plex:73");
        assertEquals(Arrays.asList("plex:41", "plex:42"), ids(r));
        assertEquals(Arrays.asList("queue plex:73", "queueUnfiltered plex:73"), api.calls);
    }

    private Resolver.Resolved resolveVideo(String... ids) throws Exception {
        return Resolver.resolve(Arrays.asList(ids), -1, false, api, backend, "s", false, true);
    }

    @Test public void theExplicitVideoModeAsksTheUnfilteredQueueDirectlyAndKeepsBoth() throws Exception {
        api.responses.put("queueUnfiltered plex:70", MIXED);
        api.responses.put("queue plex:70", ALBUM);
        Resolver.Resolved r = resolveVideo("c:plex:70");
        assertEquals(Arrays.asList("plex:71", "plex:72"), ids(r));
        assertTrue(r.tracks.get(1).video);
        assertEquals(Collections.singletonList("queueUnfiltered plex:70"), api.calls);
    }

    @Test public void theExplicitVideoModeStillResolvesAShuffledShowThroughTheUnfilteredQueue() throws Exception {
        api.responses.put("queueUnfiltered plex:60", SEASON);
        Resolver.Resolved r = Resolver.resolve(Collections.singletonList("c:plex:60"), -1, false, api, backend, "s", true, true);
        assertEquals(2, r.tracks.size());
        assertEquals(Collections.singletonList("queueUnfiltered plex:60"), api.calls);
        api.calls.clear();
        api.responses.put("queueUnfiltered plex:74", SEASON);
        assertEquals(2, Resolver.resolve(Collections.singletonList("c:plex:74"), -1, false, api, backend, "s", true).tracks.size());
    }

    @Test public void aTimeoutOnTheUnfilteredFallbackKeepsTheOriginalNotFound() throws Exception {
        MediaApi flaky = new FakeMediaApi() {
            @Override public org.json.JSONObject queue(String id, boolean shuffle) throws Exception { throw new Refused("queue", 404); }
            @Override public org.json.JSONObject queueUnfiltered(String id, boolean shuffle) throws Exception { throw new java.io.IOException("timeout"); }
        };
        try { Resolver.resolve(Collections.singletonList("c:plex:75"), -1, false, flaky, backend, "s"); fail(); }
        catch (MediaApi.Refused e) { assertEquals(404, e.status); }
    }

    @Test public void anEmptyAudioAnswerStaysEmptyWhenTheUnfilteredQueueCannotBeReached() throws Exception {
        MediaApi offline = new FakeMediaApi() {
            @Override public org.json.JSONObject queue(String id, boolean shuffle) throws Exception { return new org.json.JSONObject("{\"items\":[]}"); }
            @Override public org.json.JSONObject queueUnfiltered(String id, boolean shuffle) throws Exception { throw new java.io.IOException("offline"); }
        };
        try { Resolver.resolve(Collections.singletonList("c:plex:76"), -1, false, offline, backend, "s"); fail(); }
        catch (IllegalArgumentException e) { assertEquals("nothing here plays", e.getMessage()); }
    }

    @Test public void aVideoIsNeverAskedOfHomeShuffled() throws Exception {
        api.responses.put("queueUnfiltered plex:60", SEASON);
        Resolver.resolve(Arrays.asList("c:plex:60"), -1, false, api, backend, "s", true, true);
        assertEquals(Collections.singletonList(false), api.unfilteredShuffles);
    }

    @Test public void anInterruptedFallbackKeepsTheInterruptAndTheOriginalAnswerStands() throws Exception {
        api.responses.put("queue plex:80", "{\"items\":[]}");
        api.interruptUnfiltered = true;
        try {
            resolve("c:plex:80");
            fail("the original (empty) answer stands: nothing plays");
        } catch (IllegalArgumentException nothingPlays) { /* expected */ }
        assertTrue("the interrupt is kept, not swallowed", Thread.interrupted());
    }

    /** The real queue answer lists a season unwatched first, then watched by recency, with no startIndex (QueueService.resolveQueue). */
    private static final String PART_WATCHED = "{\"items\":["
            + ep(45, 5, true) + "," + ep(46, 6, false) + "," + ep(47, 7, false) + "," + ep(41, 1, true) + "," + ep(44, 4, true) + "]}";

    private static String ep(int id, int n, boolean watched) {
        return "{\"contentId\":\"plex:" + id + "\",\"title\":\"E" + n + "\",\"mediaType\":\"hls_video\",\"mediaUrl\":\"/s/" + id + "\","
                + "\"parentIndex\":1,\"itemIndex\":" + n + ",\"duration\":1500}";
    }

    @Test public void anEpisodeQueuesItsSeasonInEpisodeOrderAndStartsAtTheTappedOne() throws Exception {
        api.responses.put("queueUnfiltered plex:70", PART_WATCHED);
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:plex:46|plex:70"), -1, false, api, backend, "s", false, true);
        assertEquals(Arrays.asList("plex:41", "plex:44", "plex:45", "plex:46", "plex:47"), ids(r));
        assertEquals("E6 is where it starts, and E7 follows it, never the watched ones by recency", "plex:46", r.tracks.get(r.startIndex).id);
    }

    @Test public void aWatchedEpisodeStillPlaysOnThroughTheRestOfTheSeason() throws Exception {
        api.responses.put("queueUnfiltered plex:70", PART_WATCHED);
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:plex:44|plex:70"), -1, false, api, backend, "s", false, true);
        assertEquals("plex:44", r.tracks.get(r.startIndex).id);
        assertEquals("plex:47", r.tracks.get(r.tracks.size() - 1).id);
    }

    @Test public void aQueueWithNoEpisodeNumbersIsLeftInTheBackendsOrder() throws Exception {
        api.responses.put("queueUnfiltered plex:60", SEASON);
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:plex:42|plex:60"), -1, false, api, backend, "s", false, true);
        assertEquals(Arrays.asList("plex:41", "plex:42"), ids(r));
        assertEquals(1, r.startIndex);
    }

    @Test public void anEpisodeIsFoundThroughTheFallbackWithoutTheVideoFlag() throws Exception {
        api.responses.put("queue plex:70", "{\"items\":[]}");
        api.responses.put("queueUnfiltered plex:70", PART_WATCHED);
        Resolver.Resolved r = resolve("p:plex:46|plex:70");
        assertEquals("plex:46", r.tracks.get(r.startIndex).id);
        assertEquals(5, r.tracks.size());
    }

    /** A season queue as the backend really answers it: mediaType and format "video", a plain mp4 part, resumable, bare parentId. */
    private static String realEp(int id, int n) {
        return "{\"id\":\"plex:" + id + "\",\"contentId\":\"plex:" + id + "\",\"title\":\"Episode " + n + "\",\"source\":\"plex\","
                + "\"mediaUrl\":\"/api/v1/proxy/plex/library/parts/" + id + "/1587336605/file.mp4\",\"mediaType\":\"video\",\"format\":\"video\","
                + "\"duration\":1404,\"thumbnail\":\"/api/v1/proxy/plex/library/metadata/" + id + "/thumb/1\",\"resumable\":true,\"resumePosition\":null,"
                + "\"watchProgress\":null,\"parentTitle\":\"Season 2\",\"grandparentTitle\":\"Sample Show\",\"parentId\":\"700\",\"parentIndex\":2,\"itemIndex\":" + n + ","
                + "\"artist\":\"Sample Show\",\"album\":\"Season 2\",\"listId\":null,\"metadata\":{\"parentTitle\":\"Season 2\"}}";
    }

    private static final String REAL_SEASON = "{\"source\":\"plex\",\"id\":\"plex:700\",\"count\":3,\"items\":[" + realEp(701, 1) + "," + realEp(702, 2) + "," + realEp(703, 3) + "]}";

    @Test public void everyEpisodeOfARealSeasonQueueIsVideoAndPlaysFromTheTappedOne() throws Exception {
        api.responses.put("queueUnfiltered plex:700", REAL_SEASON);
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:plex:702|plex:700"), -1, false, api, backend, "s", false, true);
        assertEquals(3, r.tracks.size());
        for (Track t : r.tracks) assertTrue(t.id + " is video", t.video);
        assertEquals("plex:702", r.tracks.get(r.startIndex).id);
        assertFalse("the audio-only profile is never asked for a video tap", api.calls.contains("queue plex:700"));
    }

    private static final String PLAYLIST = "{\"items\":["
            + "{\"contentId\":\"share:pl-1a2b3c4d:0\",\"title\":\"One\",\"mediaType\":\"video\",\"mediaUrl\":\"/api/v1/share/playlists/pl-1a2b3c4d/items/0/media\",\"duration\":100},"
            + "{\"contentId\":\"share:pl-1a2b3c4d:1\",\"title\":\"Two\",\"mediaType\":\"video\",\"mediaUrl\":\"/api/v1/share/playlists/pl-1a2b3c4d/items/1/media\",\"duration\":100},"
            + "{\"contentId\":\"share:pl-1a2b3c4d:2\",\"title\":\"Three\",\"mediaType\":\"video\",\"mediaUrl\":\"/api/v1/share/playlists/pl-1a2b3c4d/items/2/media\",\"duration\":100}]}";

    @Test public void aPlaylistShareResolvesToItsWholeQueueThroughTheGenericPath() throws Exception {
        // The play route answers the playlist's first item for the container id: the generic rule queues the whole container.
        String played = "{\"contentId\":\"share:pl-1a2b3c4d:0\",\"title\":\"One\",\"mediaType\":\"video\",\"mediaUrl\":\"/api/v1/play-resolved/0\"}";
        api.responses.put("play share:pl-1a2b3c4d?resume=false", played);
        api.responses.put("play share:pl-1a2b3c4d", played);
        api.responses.put("queueUnfiltered share:pl-1a2b3c4d", PLAYLIST);
        api.responses.put("queue share:pl-1a2b3c4d", PLAYLIST);
        Resolver.Resolved r = Resolver.resolve(Arrays.asList("p:share:pl-1a2b3c4d"), -1, false, api, backend, "s", false, true);
        assertEquals("every item of the playlist, each to resolve its own media when reached", 3, r.tracks.size());
        assertEquals("share:pl-1a2b3c4d:0", r.tracks.get(0).id);
        assertEquals("share:pl-1a2b3c4d:2", r.tracks.get(2).id);
        assertTrue("video, so no audio-only rendition", r.tracks.get(1).video);
        assertTrue(r.tracks.get(1).url.endsWith("/api/v1/share/playlists/pl-1a2b3c4d/items/1/media"));
        // The first item plays from what /play answered (it made that item's job); the queue's media route would 404 until ready.
        assertTrue("the first item resolves through /play: " + r.tracks.get(0).url, r.tracks.get(0).url.endsWith("/api/v1/play-resolved/0"));
        assertEquals(0, r.startIndex);
        assertTrue("a share is ephemeral: no progress, no list remembered", Ephemeral.isShare("share:pl-1a2b3c4d:1"));
    }

    private static final String SHARED_FILE = "{\"contentId\":\"youtube:abc123\",\"title\":\"A clip\",\"mediaType\":\"video\","
            + "\"mediaUrl\":\"/api/v1/share/jobs/s0123456789ab/media\",\"duration\":600,\"format\":\"video\"}";

    @Test public void aShareHomeForgotPlaysAsTheVideosOwnIdAndKeepsTheShareId() throws Exception {
        ShareCanonical.clearForTests();
        ShareCanonical.note("s0123456789ab", "youtube:abc123");
        api.responses.put("play youtube:abc123?resume=false", SHARED_FILE);
        Resolver.Resolved r = resolve("p:share:s0123456789ab");
        assertEquals(Arrays.asList("play share:s0123456789ab", "play youtube:abc123?resume=false"), api.calls);
        assertEquals(1, r.tracks.size());
        assertEquals("the track keeps the share's id: nothing remembers it", "share:s0123456789ab", r.tracks.get(0).id);
        assertTrue(Ephemeral.isShare(r.tracks.get(0).id));
        assertTrue(r.tracks.get(0).video);
        assertTrue(r.tracks.get(0).url.endsWith("/api/v1/share/jobs/s0123456789ab/media"));
        assertEquals("s0123456789ab", r.tracks.get(0).shareJob);
        ShareCanonical.clearForTests();
    }

    @Test public void aShareHomeStillKnowsIsAskedAsItsJob() throws Exception {
        ShareCanonical.clearForTests();
        ShareCanonical.note("s0123456789ab", "youtube:abc123");
        api.responses.put("play share:s0123456789ab", SHARED_FILE.replace("youtube:abc123", "share:s0123456789ab"));
        Resolver.Resolved r = resolve("p:share:s0123456789ab");
        assertEquals(Collections.singletonList("play share:s0123456789ab"), api.calls);
        assertEquals("share:s0123456789ab", r.tracks.get(0).id);
        ShareCanonical.clearForTests();
    }

    @Test public void aForgottenShareWithNoKnownVideoIdIsStillRefused() throws Exception {
        ShareCanonical.clearForTests();
        try { resolve("p:share:s0123456789ab"); fail(); }
        catch (MediaApi.Refused e) { assertEquals(404, e.status); }
        ShareCanonical.note("s0123456789ab", "share:s0123456789ab");
        assertEquals("a legacy id is never recorded as the video's own", "", ShareCanonical.of("share:s0123456789ab"));
        ShareCanonical.note("s0123456789ab", "youtube:abc123");
        assertEquals("youtube:abc123", ShareCanonical.of("share:s0123456789ab"));
        assertEquals("only a job's id is looked up", "", ShareCanonical.of("youtube:abc123"));
        ShareCanonical.clearForTests();
    }

    // A direct share (a Libby book): /play share:<job> answers the part in progress under its own id, at its place, and
    // /queue share:<job> the book's parts under their own ids (share.md, "Direct sources").
    private static final String JOB = "s0123456789ab";
    private static final String LOAN = "libby:loan/1/2";
    private static String part(String key, int resume) {
        return "{\"contentId\":\"" + LOAN + "/part/" + key + "\",\"title\":\"Part " + key + "\",\"mediaType\":\"audio\","
                + "\"mediaUrl\":\"/api/v1/proxy/libby/" + key + "\",\"duration\":3600,\"resumable\":true"
                + (resume > 0 ? ",\"resumePosition\":" + resume : "") + "}";
    }
    private static final String DIRECT_PARTS = "{\"items\":[" + part("a", 0) + "," + part("b", 300) + "," + part("c", 0) + "]}";

    @Test public void aDirectShareQueuesItsBookUnderThePartsOwnIdsMarkedWithItsJob() throws Exception {
        ShareCanonical.clearForTests();
        api.responses.put("play share:" + JOB, part("b", 300));
        api.responses.put("queue share:" + JOB, DIRECT_PARTS);
        Resolver.Resolved r = resolve("p:share:" + JOB);
        assertEquals(Arrays.asList(LOAN + "/part/a", LOAN + "/part/b", LOAN + "/part/c"), ids(r));
        assertEquals(1, r.startIndex);
        assertEquals(300_000, r.startPositionMs);
        for (Track t : r.tracks) {
            assertEquals("each part says which share brought it (the Starting frame lands by it)", JOB, t.shareJob);
            assertEquals(JOB, t.toJson().getString("shareJob"));
            assertFalse("a part keeps its place: never ephemeral", Ephemeral.isShare(t.id));
        }
    }

    @Test public void aDirectShareHomeForgotQueuesTheBookFromItsOwnIdAndKeepsThePartsIds() throws Exception {
        ShareCanonical.clearForTests();
        ShareCanonical.note(JOB, LOAN);
        // Asked with resume=false, /play names no place: the book's queue does.
        api.responses.put("play " + LOAN + "?resume=false", part("b", 0));
        api.responses.put("queue " + LOAN, DIRECT_PARTS);
        Resolver.Resolved r = resolve("p:share:" + JOB);
        assertEquals("the whole book, not one part renamed to the share", Arrays.asList(LOAN + "/part/a", LOAN + "/part/b", LOAN + "/part/c"), ids(r));
        assertEquals(1, r.startIndex);
        assertEquals(300_000, r.startPositionMs);
        for (Track t : r.tracks) {
            assertEquals(JOB, t.shareJob);
            assertFalse("progress is kept: no part is under the share's id", Ephemeral.isShare(t.id));
        }
        ShareCanonical.clearForTests();
    }

    @Test public void aPlainIdIsNeverMarkedWithAShare() throws Exception {
        for (Track t : resolve("c:plex:10").tracks) {
            assertEquals("", t.shareJob);
            assertFalse(t.toJson().has("shareJob"));
        }
    }

    @Test public void aDirectShareWhoseQueueIsEmptyPlaysTheAnsweredPartAloneUnderItsOwnId() throws Exception {
        ShareCanonical.clearForTests();
        api.responses.put("play share:" + JOB, part("b", 300));
        api.responses.put("queue share:" + JOB, "{\"items\":[]}");
        Resolver.Resolved r = resolve("p:share:" + JOB);
        assertEquals(Collections.singletonList(LOAN + "/part/b"), ids(r));
        assertEquals(300_000, r.startPositionMs);
        assertEquals(JOB, r.tracks.get(0).shareJob);
    }

    @Test public void aDirectShareWhoseQueueIsRefusedPlaysTheAnsweredPartAlone() throws Exception {
        ShareCanonical.clearForTests();
        api.responses.put("play share:" + JOB, part("b", 300));   // no queue answer: refused (404)
        Resolver.Resolved r = resolve("p:share:" + JOB);
        assertEquals(Collections.singletonList(LOAN + "/part/b"), ids(r));
        assertEquals(300_000, r.startPositionMs);
        assertEquals(JOB, r.tracks.get(0).shareJob);
        assertFalse(Ephemeral.isShare(r.tracks.get(0).id));
    }

    @Test public void aForgottenDirectShareWhoseQueueIsEmptyOrRefusedPlaysThePartAloneUnderItsOwnId() throws Exception {
        ShareCanonical.clearForTests();
        ShareCanonical.note(JOB, LOAN);
        api.responses.put("play " + LOAN + "?resume=false", part("b", 0));
        Resolver.Resolved refused = resolve("p:share:" + JOB);
        assertEquals("never renamed to the share: its place is kept", Collections.singletonList(LOAN + "/part/b"), ids(refused));
        assertEquals(JOB, refused.tracks.get(0).shareJob);
        api.responses.put("queue " + LOAN, "{\"items\":[]}");
        Resolver.Resolved empty = resolve("p:share:" + JOB);
        assertEquals(Collections.singletonList(LOAN + "/part/b"), ids(empty));
        assertEquals(JOB, empty.tracks.get(0).shareJob);
        ShareCanonical.clearForTests();
    }

    @Test public void aForgottenDirectShareWithAnExplicitPositionDoesNotTakeTheQueuesPlace() throws Exception {
        ShareCanonical.clearForTests();
        ShareCanonical.note(JOB, LOAN);
        api.responses.put("play " + LOAN + "?resume=false", part("b", 0));
        api.responses.put("queue " + LOAN, DIRECT_PARTS);
        Resolver.Resolved r = Resolver.resolve(Collections.singletonList("p:share:" + JOB), 0, true, api, backend, "s");
        assertEquals(LOAN + "/part/b", r.tracks.get(r.startIndex).id);
        assertEquals("the caller names the place", 0, r.startPositionMs);
        ShareCanonical.clearForTests();
    }

    @Test public void onlyTheShareIdsTracksAreMarkedInARequestOfSeveralIds() throws Exception {
        ShareCanonical.clearForTests();
        api.responses.put("play share:" + JOB, part("b", 300));
        api.responses.put("queue share:" + JOB, DIRECT_PARTS);
        api.responses.put("play plex:11", "{\"contentId\":\"plex:11\",\"title\":\"One\",\"mediaType\":\"audio\",\"mediaUrl\":\"/s/11\",\"duration\":100}");
        Resolver.Resolved r = resolve("p:plex:11", "p:share:" + JOB, "c:plex:10");
        assertEquals(Arrays.asList("plex:11", LOAN + "/part/a", LOAN + "/part/b", LOAN + "/part/c", "plex:11", "plex:12"), ids(r));
        String[] want = { "", JOB, JOB, JOB, "", "" };
        for (int i = 0; i < want.length; i++) assertEquals("track " + i, want[i], r.tracks.get(i).shareJob);
    }
}
