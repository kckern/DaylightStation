package net.kckern.daylight.cap.mediaservice;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.ArrayList;
import java.util.List;

/**
 * Scripture, talks, hymns and poems in the car (readalong spec 7.4, 10.7, task B17): the car's
 * voice search asks the text sources beside Plex, its browse opens text levels, and a talk it
 * starts is always its sound alone, kept or not.
 */
public class CarTextTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private CoreRuntime core;
    private MediaServiceCapability cap;
    private final FakeMediaApi api = new FakeMediaApi();
    private long now = 0;

    private static final String CONF = "text:talk/ldsgc/ldsgc202510";
    private static final String TALK = "talk:ldsgc/ldsgc202510/12";
    private static final String TALK2 = "talk:ldsgc/ldsgc202510/13";
    private static final String ALMA_32 = "readalong:scripture/bom/sebom/34700";

    @Before public void setUp() throws Exception {
        core = TestCore.create(tmp.newFolder());
        cap = new MediaServiceCapability(api, () -> now, x -> { });
        core.add(cap);
        core.prepare(new JSONObject());
        core.settings().set(Backend.BASE_URL, "https://kiosk.example");
    }

    @After public void tearDown() { cap.stop(); TestCore.releaseMainThread(); }

    private JSONObject search(String query) throws Exception {
        return cap.call(new JSONObject().put("op", "search").put("query", query)).body;
    }

    private static List<String> ids(JSONObject answer) throws Exception {
        List<String> out = new ArrayList<>();
        JSONArray items = answer.getJSONArray("items");
        for (int i = 0; i < items.length(); i++) out.add(items.getJSONObject(i).getString("id"));
        return out;
    }

    private static JSONObject textRow(String id, String title, String kind, String match, boolean container) throws Exception {
        JSONObject meta = new JSONObject().put("textKind", kind).put("match", new JSONObject().put("kind", match));
        JSONObject row = new JSONObject().put("id", id).put("title", title).put("metadata", meta);
        if (container) return row.put("itemType", "container");
        String n = id.substring(id.lastIndexOf('/') + 1);
        if ("talk".equals(kind)) {
            meta.put("picture", true);
            return row.put("itemType", "leaf").put("mediaType", "video").put("mediaUrl", "/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/" + n);
        }
        return row.put("itemType", "leaf").put("mediaType", "audio").put("mediaUrl", "/api/v1/proxy/readalong/" + n);
    }

    private static final String PLEX_SONG = "{\"items\":[{\"id\":\"plex:101\",\"title\":\"Alma Song\",\"mediaType\":\"audio\","
            + "\"mediaUrl\":\"/api/v1/proxy/plex/101\",\"metadata\":{\"artist\":\"A Band\"}}]}";

    // ── voice search ──────────────────────────────────────────────────────────

    @Test public void theCarsSearchAsksTheTextSourcesAndPlaysAReferenceFirst() throws Exception {
        api.responses.put("search alma 32 50", PLEX_SONG);
        api.responses.put("search-text alma 32", new JSONObject().put("items", new JSONArray()
                .put(textRow("readalong:scripture/bom/sebom/34000", "Alma 30", "scripture", "phrase", false))
                .put(textRow("readalong:scripture/bom/sebom/34100", "Alma 31", "scripture", "words", false))
                .put(textRow(ALMA_32, "Alma 32", "scripture", "reference", false))).toString());
        JSONObject r = search("alma 32");
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertTrue("the text sources were asked", api.calls.contains("search-text alma 32"));
        assertEquals("the reference first, then Plex; rows found by their words are for reading, not the car",
                java.util.Arrays.asList("p:" + ALMA_32, "p:plex:101"), ids(r));
        assertEquals("\"play alma 32\" plays the chapter", "p:" + ALMA_32, r.getString("best"));
    }

    @Test public void theCarFindsATalkABookAndASpeakerByName() throws Exception {
        api.responses.put("search stevenson 50", "{\"items\":[]}");
        api.responses.put("search-text stevenson", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK, "A Talk", "talk", "name", false))
                .put(textRow("text:scripture/bom/alma", "Alma", "scripture", "book", true))
                .put(textRow("text:talk/speaker/gary-e-stevenson", "Gary E. Stevenson", "talk", "name", true))
                .put(textRow("singalong:primary/2", "A Primary Song", "hymn", "name", false))).toString());
        JSONObject r = search("stevenson");
        assertEquals(java.util.Arrays.asList("p:" + TALK, "c:text:scripture/bom/alma", "c:text:talk/speaker/gary-e-stevenson"), ids(r));
        JSONObject talk = r.getJSONArray("items").getJSONObject(0);
        assertTrue("a talk is listed as something to play, not refused as video", talk.getBoolean("playable"));
        assertTrue(r.getJSONArray("items").getJSONObject(1).getBoolean("browsable"));
        assertTrue(r.getJSONArray("items").getJSONObject(2).getBoolean("browsable"));
        assertEquals("p:" + TALK, r.getString("best"));
    }

    @Test public void plexFailingAloneStillFindsTheText() throws Exception {
        api.plexDown = true;
        api.responses.put("search-text hymn 5", new JSONObject().put("items", new JSONArray()
                .put(textRow("singalong:hymn/5", "High on the Mountain Top", "hymn", "name", false))).toString());
        JSONObject r = search("hymn 5");
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertEquals(java.util.Arrays.asList("p:singalong:hymn/5"), ids(r));
    }

    @Test public void plexFailingWithNoTextFoundIsStillAFailure() throws Exception {
        assertEquals("Plex 404 and no text: as before", 404, cap.call(new JSONObject().put("op", "search").put("query", "x")).status);
        api.down = true;
        assertEquals(502, cap.call(new JSONObject().put("op", "search").put("query", "y")).status);
    }

    /** Plex failing with no row the car can use (a Primary song, a by-words row, no mediaUrl) is still Plex's failure. */
    @Test public void plexFailingWithNothingTheCarCanUseIsAFailureAndTheLastAnswerStandsIn() throws Exception {
        JSONObject noUrl = textRow("singalong:hymn/7", "No Sound", "hymn", "name", false);
        noUrl.remove("mediaUrl");
        String useless = new JSONObject().put("items", new JSONArray()
                .put(textRow("singalong:primary/2", "A Primary Song", "hymn", "name", false))
                .put(textRow(ALMA_32, "Alma 32", "scripture", "phrase", false))
                .put(noUrl)).toString();
        api.plexDown = true;
        api.responses.put("search-text faith hope", useless);
        assertEquals(502, cap.call(new JSONObject().put("op", "search").put("query", "faith hope")).status);
        // A whole answer a minute old stands in when Plex fails and the text half has nothing to add.
        api.plexDown = false;
        api.responses.put("search faith 50", PLEX_SONG);
        assertEquals(java.util.Arrays.asList("p:plex:101"), ids(search("faith")));
        now += 61_000;
        api.plexDown = true;
        api.responses.put("search-text faith", useless);
        assertEquals("the last answer, not a failure", java.util.Arrays.asList("p:plex:101"), ids(search("faith")));
    }

    // ── what "play <name>" plays (spec 10.7): a name the car said, ahead of Plex ──

    private static final String PLEX_TWO = "{\"items\":["
            + "{\"id\":\"plex:201\",\"title\":\"Hymn 5 (Live)\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/plex/201\"},"
            + "{\"id\":\"plex:202\",\"title\":\"Peacemakers\",\"mediaType\":\"audio\",\"mediaUrl\":\"/api/v1/proxy/plex/202\"}]}";

    @Test public void playHymnFivePlaysTheHymnAheadOfPlex() throws Exception {
        api.responses.put("search hymn 5 50", PLEX_TWO);
        api.responses.put("search-text hymn 5", new JSONObject().put("items", new JSONArray()
                .put(textRow("singalong:hymn/50", "Come, Thou Fount", "hymn", "name", false))
                .put(textRow("singalong:hymn/5", "High on the Mountain Top", "hymn", "name", false))).toString());
        JSONObject r = search("hymn 5");
        assertEquals("p:singalong:hymn/5", r.getString("best"));
        assertEquals(java.util.Arrays.asList("p:singalong:hymn/5", "p:plex:201", "p:plex:202", "p:singalong:hymn/50"), ids(r));
        api.responses.put("search 5 50", PLEX_TWO);
        api.responses.put("search-text 5", new JSONObject().put("items", new JSONArray()
                .put(textRow("singalong:hymn/5", "High on the Mountain Top", "hymn", "name", false))).toString());
        assertEquals("a number alone is a hymn number", "p:singalong:hymn/5", search("5").getString("best"));
    }

    @Test public void anExactTalkTitlePlaysTheTalkAheadOfPlex() throws Exception {
        api.responses.put("search blessed are the peacemakers 50", PLEX_TWO);
        api.responses.put("search-text blessed are the peacemakers", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK2, "Blessed Are the Peacekeepers", "talk", "name", false))
                .put(textRow(TALK, "Blessed Are the Peacemakers", "talk", "name", false))).toString());
        JSONObject r = search("blessed are the peacemakers");
        assertEquals("p:" + TALK, r.getString("best"));
        assertEquals("p:" + TALK, ids(r).get(0));
        api.responses.put("search faith & works 50", PLEX_TWO);
        api.responses.put("search-text faith & works", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK, "Faith and Works", "talk", "name", false))).toString());
        assertEquals("\"&\" is \"and\"", "p:" + TALK, search("faith & works").getString("best"));
    }

    @Test public void aNameThatIsNotExactStaysBehindPlex() throws Exception {
        api.responses.put("search peacemakers 50", PLEX_TWO);
        api.responses.put("search-text peacemakers", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK, "Blessed Are the Peacemakers", "talk", "name", false))
                .put(textRow("singalong:hymn/5", "High on the Mountain Top", "hymn", "name", false))).toString());
        JSONObject r = search("peacemakers");
        assertEquals("p:plex:201", r.getString("best"));
        assertEquals(java.util.Arrays.asList("p:plex:201", "p:plex:202", "p:" + TALK, "p:singalong:hymn/5"), ids(r));
    }

    @Test public void aReferenceComesBeforeAnExactTitleOrAHymnNumber() throws Exception {
        api.responses.put("search alma 32 50", PLEX_TWO);
        api.responses.put("search-text alma 32", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK, "Alma 32", "talk", "name", false))
                .put(textRow(ALMA_32, "Alma 32", "scripture", "reference", false))).toString());
        assertEquals("p:" + ALMA_32, search("alma 32").getString("best"));
    }

    /** A speaker row as home answers 2+ talks by one speaker (match.field speaker). */
    private static JSONObject speakerRow(String slug, String name) throws Exception {
        JSONObject row = textRow("text:talk/speaker/" + slug, name, "talk", "name", true);
        row.getJSONObject("metadata").getJSONObject("match").put("field", "speaker");
        return row;
    }

    @Test public void playAlmaPlaysTheBookAheadOfPlex() throws Exception {
        api.responses.put("search alma 50", PLEX_SONG);
        api.responses.put("search-text alma", new JSONObject().put("items", new JSONArray()
                .put(textRow("readalong:scripture/bom/sebom/34000", "Alma 30", "scripture", "name", false))
                .put(textRow("text:scripture/bom/alma", "Alma", "scripture", "book", true))).toString());
        JSONObject r = search("alma");
        assertEquals("the book plays from its first chapter", "p:text:scripture/bom/alma", r.getString("best"));
        assertEquals(java.util.Arrays.asList("c:text:scripture/bom/alma", "p:plex:101", "p:readalong:scripture/bom/sebom/34000"), ids(r));
    }

    @Test public void playASpeakerPlaysTheirTalksAheadOfPlex() throws Exception {
        api.responses.put("search gary e stevenson 50", PLEX_TWO);
        api.responses.put("search-text gary e stevenson", new JSONObject().put("items", new JSONArray()
                .put(textRow(TALK, "A Talk", "talk", "name", false))
                .put(speakerRow("gary-e-stevenson", "Gary E. Stevenson"))).toString());
        JSONObject r = search("gary e stevenson");
        assertEquals("p:text:talk/speaker/gary-e-stevenson", r.getString("best"));
        assertEquals("c:text:talk/speaker/gary-e-stevenson", ids(r).get(0));
    }

    @Test public void anItemNamedExactlyComesBeforeABookOfThatName() throws Exception {
        api.responses.put("search alma 50", PLEX_SONG);
        api.responses.put("search-text alma", new JSONObject().put("items", new JSONArray()
                .put(textRow("text:scripture/bom/alma", "Alma", "scripture", "book", true))
                .put(textRow(TALK, "Alma", "talk", "name", false))).toString());
        assertEquals("p:" + TALK, search("alma").getString("best"));
        api.responses.put("search hymn 5 50", PLEX_TWO);
        api.responses.put("search-text hymn 5", new JSONObject().put("items", new JSONArray()
                .put(speakerRow("hymn-5", "Hymn 5"))
                .put(textRow("singalong:hymn/5", "High on the Mountain Top", "hymn", "name", false))).toString());
        assertEquals("a hymn's number before a speaker", "p:singalong:hymn/5", search("hymn 5").getString("best"));
    }

    @Test public void aBookOrSpeakerNotNamedExactlyStaysBehindPlex() throws Exception {
        api.responses.put("search alma the younger 50", PLEX_SONG);
        api.responses.put("search-text alma the younger", new JSONObject().put("items", new JSONArray()
                .put(textRow("text:scripture/bom/alma", "Alma", "scripture", "book", true))).toString());
        assertEquals("p:plex:101", search("alma the younger").getString("best"));
        api.responses.put("search stevenson 50", PLEX_SONG);
        api.responses.put("search-text stevenson", new JSONObject().put("items", new JSONArray()
                .put(speakerRow("gary-e-stevenson", "Gary E. Stevenson"))).toString());
        assertEquals("p:plex:101", search("stevenson").getString("best"));
        // A container matched any other way (a conference by its name) is not moved first.
        api.responses.put("search october 2025 50", PLEX_SONG);
        api.responses.put("search-text october 2025", new JSONObject().put("items", new JSONArray()
                .put(textRow(CONF, "October 2025", "talk", "name", true))).toString());
        assertEquals("p:plex:101", search("october 2025").getString("best"));
    }

    @Test public void aLateTextHalfIsDroppedAndNotHeldForTheMinute() throws Exception {
        api.responses.put("search alma 32 50", PLEX_SONG);
        api.responses.put("search-text alma 32", new JSONObject().put("items", new JSONArray()
                .put(textRow(ALMA_32, "Alma 32", "scripture", "reference", false))).toString());
        api.delayMs.put("search-text alma 32", MediaServiceCapability.TEXT_SEARCH_WAIT_MS + 1_500);
        assertEquals("Plex's half is not held up past the bound", java.util.Arrays.asList("p:plex:101"), ids(search("alma 32")));
        api.delayMs.remove("search-text alma 32");
        assertEquals("asked again at once: the partial answer was not kept",
                java.util.Arrays.asList("p:" + ALMA_32, "p:plex:101"), ids(search("alma 32")));
        int asked = api.calls.size();
        search("alma 32");
        assertEquals("a whole answer is held for the minute", asked, api.calls.size());
    }

    // ── browse ────────────────────────────────────────────────────────────────

    private JSONObject browse(String parent, int page) throws Exception {
        // A car names no kind.
        return cap.call(new JSONObject().put("op", "browse").put("parent", parent).put("page", page).put("pageSize", 50)).body;
    }

    /** A talk row as home lists it: its listId is the level it was listed in (a conference, a speaker's list). */
    private static String talkRow(int n, String listId, String session) {
        return "{\"id\":\"talk:ldsgc/ldsgc202510/" + n + "\",\"title\":\"Talk " + n + "\",\"line2\":\"Elder A · 13 min\",\"kind\":\"talk\","
                + "\"playable\":true,\"browsable\":false,\"listId\":\"" + listId + "\"" + (session == null ? "" : ",\"session\":\"" + session + "\"") + "}";
    }

    @Test public void theCarOpensAConferenceABookAndASpeakerList() throws Exception {
        api.responses.put("text-browse talk/ldsgc/ldsgc202510", "{\"id\":\"" + CONF + "\",\"title\":\"October 2025\",\"kind\":\"series\",\"items\":["
                + talkRow(12, CONF, "Saturday Morning") + "," + talkRow(13, CONF, "Saturday Afternoon") + "],\"total\":2}");
        api.responses.put("text-browse scripture/bom/alma", "{\"id\":\"text:scripture/bom/alma\",\"title\":\"Alma\",\"kind\":\"book\",\"items\":["
                + "{\"id\":\"" + ALMA_32 + "\",\"title\":\"Alma 32\",\"kind\":\"scripture\",\"playable\":true,\"browsable\":false,\"listId\":\"text:scripture/bom/alma\"}],\"total\":1}");
        api.responses.put("text-browse talk/speaker/gary-e-stevenson", "{\"id\":\"text:talk/speaker/gary-e-stevenson\",\"title\":\"Gary E. Stevenson\",\"kind\":\"speaker\",\"items\":["
                + talkRow(12, "text:talk/speaker/gary-e-stevenson", null) + "],\"total\":1}");

        JSONArray conference = browse("c:" + CONF, 0).getJSONArray("items");
        List<String> playable = new ArrayList<>();
        for (int i = 0; i < conference.length(); i++) {
            JSONObject row = conference.getJSONObject(i);
            // Session headings are the phone's page only: BrowseAnswer drops a row neither playable nor browsable.
            if (row.optBoolean("playable")) playable.add(row.getString("id"));
            else assertFalse("a heading opens nothing", row.optBoolean("browsable"));
        }
        assertEquals("a conference lists its talks, each playing with the rest after it",
                java.util.Arrays.asList("p:" + TALK + "|" + CONF, "p:" + TALK2 + "|" + CONF), playable);
        assertEquals("p:" + ALMA_32 + "|text:scripture/bom/alma",
                browse("c:text:scripture/bom/alma", 0).getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("p:" + TALK + "|text:talk/speaker/gary-e-stevenson",
                browse("c:text:talk/speaker/gary-e-stevenson", 0).getJSONArray("items").getJSONObject(0).getString("id"));
        assertEquals("a browser's own paging has nothing further", 0, browse("c:" + CONF, 1).getJSONArray("items").length());
    }

    // ── a talk the car starts is its sound alone ───────────────────────────────

    private static JSONObject talkItem(String id) throws Exception {
        String n = id.substring(id.lastIndexOf('/') + 1);
        return new JSONObject().put("contentId", id).put("title", "Talk " + n).put("mediaType", "video")
                .put("mediaUrl", "/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/" + n).put("duration", 796)
                .put("album", "October 2025").put("resumable", true)
                .put("metadata", new JSONObject().put("textKind", "talk").put("picture", true));
    }

    private JSONArray resolve(String mediaId, boolean car) throws Exception {
        JSONObject request = new JSONObject().put("op", "resolve").put("ids", new JSONArray().put(mediaId));
        if (car) request.put("talkAudio", true);
        JSONObject body = cap.call(request).body;
        assertTrue(body.toString(), body.optBoolean("ok"));
        return body.getJSONArray("tracks");
    }

    private static void allSound(JSONArray tracks) throws Exception {
        assertTrue(tracks.length() > 0);
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject t = tracks.getJSONObject(i);
            assertTrue("the rendition, never the mp4: " + t, t.getString("url").endsWith("?stream=audio"));
            assertFalse(t.has("picture"));
            assertFalse(t.optBoolean("video"));
            assertEquals("audio/mp4", t.getString("mime"));
        }
    }

    @Test public void aTalkTappedInAConferenceInTheCarIsItsSoundWithTheRestAfterIt() throws Exception {
        api.responses.put("queue " + CONF, new JSONObject().put("items", new JSONArray().put(talkItem(TALK)).put(talkItem(TALK2))).toString());
        JSONArray car = resolve("p:" + TALK + "|" + CONF, true);
        assertEquals(2, car.length());
        allSound(car);
        assertEquals(TALK, car.getJSONObject(0).getString("id"));
        assertEquals("talk", car.getJSONObject(0).getString("textKind"));
        JSONArray phone = resolve("p:" + TALK + "|" + CONF, false);
        assertTrue("the phone (Watch and read) still gets the picture", phone.getJSONObject(0).optBoolean("picture"));
    }

    @Test public void aKeptTalkOfflineInTheCarIsItsSoundAlone() throws Exception {
        // A record kept before talks were kept by their sound: still the rendition, so the copy under the content id's key plays.
        JSONObject mp4 = new JSONObject().put("id", TALK).put("url", "https://kiosk.example/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12")
                .put("title", "T").put("durationMs", 796_000).put("textKind", "talk").put("picture", true).put("mime", "video/mp4");
        cap.kept().save(TALK, "T", null, new JSONArray().put(mp4), 1);
        api.down = true;
        allSound(resolve("c:" + TALK, true));
    }
}
