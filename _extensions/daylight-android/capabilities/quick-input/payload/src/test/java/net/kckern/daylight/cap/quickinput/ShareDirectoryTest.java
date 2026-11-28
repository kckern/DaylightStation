package net.kckern.daylight.cap.quickinput;

import static org.junit.Assert.*;

import net.kckern.daylight.cap.quickinput.ShareDestinations.Dest;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Group;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Result;
import net.kckern.daylight.core.backend.Http;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class ShareDirectoryTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private File state;
    private long now = 5_000_000L;
    private final List<String> gets = Collections.synchronizedList(new ArrayList<String>());
    private final List<String> mediaCalls = Collections.synchronizedList(new ArrayList<String>());
    private boolean backendDown;
    private int targetsStatus = 200;
    private String targetsBody = "{\"defaultTarget\":\"screen-a\",\"phone\":true,\"targets\":[{\"id\":\"screen-a\",\"label\":\"Screen A\"},{\"id\":\"screen-b\",\"label\":\"Screen B\"}]}";
    private boolean mediaReady = true;
    private String screensAnswer = "{\"ok\":true,\"items\":[{\"id\":\"screen-a\",\"name\":\"A\",\"type\":\"shield-tv\"},{\"id\":\"screen-b\",\"name\":\"B\",\"type\":\"shield-tv\"},{\"id\":\"screen-x\",\"name\":\"X\",\"type\":\"\"}]}";
    private final Map<String, String> sessions = new HashMap<>();
    private boolean urlBroken;

    private final Http http = new Http() {
        @Override public Reply get(String url) throws IOException {
            gets.add(url);
            if (backendDown) throw new IOException("no route to host");
            if (url.endsWith("/api/v1/share/targets")) return new Reply(targetsStatus, targetsBody);
            throw new AssertionError(url);
        }
        @Override public Reply postJson(String url, String json) { throw new AssertionError(); }
        @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) { throw new AssertionError(); }
    };

    private final ShareDirectory.Media media = request -> {
        mediaCalls.add(request);
        if (!mediaReady) throw new IllegalStateException("not ready");
        org.json.JSONObject r = new org.json.JSONObject(request);
        if ("screens".equals(r.getString("op"))) return screensAnswer;
        String answer = sessions.get(r.getString("device"));
        return answer == null ? "{\"ok\":true,\"status\":204}" : answer;
    };

    private ShareDirectory directory() {
        return new ShareDirectory(http, p -> {
            if (urlBroken) throw new IllegalStateException("not configured");
            return "https://home.example" + p;
        }, media, state, () -> now,
                () -> new Dest("share", "share", "Share", "", Group.AVAILABLE, false));
    }

    @Before public void setUp() throws Exception { state = new File(tmp.newFolder(), "share-destinations.json"); }

    private static List<String> ids(Result r) {
        List<String> out = new ArrayList<>();
        for (Dest d : r.items) out.add(d.id);
        return out;
    }

    @Test public void theBackendTargetsAreIntersectedWithTheLiveScreens() {
        Result r = directory().load();
        assertEquals("live", r.source);
        assertEquals(Arrays.asList("phone", "share-screen-a", "share-screen-b"), ids(r));
        assertEquals("share-screen-a", r.preselected().id);
        assertEquals("https://home.example/api/v1/share/targets", gets.get(0));
    }

    @Test public void aScreenWhoseSessionIsOffOrNotOnIsFiledUnderOff() {
        sessions.put("screen-a", "{\"ok\":true,\"status\":503}");
        sessions.put("screen-b", "{\"ok\":true,\"status\":404}");
        Result r = directory().load();
        assertEquals(Group.OFF, r.items.get(1).group);
        assertEquals(Group.OFF, r.items.get(2).group);
        assertEquals("phone", r.preselected().id);
    }

    @Test public void aPlayingScreenAndAnUncheckableOneAreAvailable() {
        sessions.put("screen-a", "{\"ok\":true,\"status\":200}");
        sessions.put("screen-b", "{\"ok\":true,\"status\":500}");
        Result r = directory().load();
        assertEquals(Group.AVAILABLE, r.items.get(1).group);
        assertEquals(Group.AVAILABLE, r.items.get(2).group);
    }

    @Test public void aTargetThatIsNotALiveScreenIsOff() {
        screensAnswer = "{\"ok\":true,\"items\":[{\"id\":\"screen-b\",\"name\":\"B\",\"type\":\"\"}]}";
        Result r = directory().load();
        assertEquals(Arrays.asList("phone", "share-screen-b", "share-screen-a"), ids(r));
        assertEquals(Group.OFF, r.items.get(2).group);
    }

    @Test public void withoutTheMediaServiceEveryTargetIsAvailable() {
        mediaReady = false;
        Result r = directory().load();
        assertEquals("live", r.source);
        assertEquals(Group.AVAILABLE, r.items.get(1).group);
        assertEquals(Group.AVAILABLE, r.items.get(2).group);
    }

    @Test public void aMediaAnswerThatIsAFailureCountsAsNoLiveList() {
        screensAnswer = "{\"ok\":false,\"error\":\"unreachable\"}";
        assertEquals(Group.AVAILABLE, directory().load().items.get(2).group);
    }

    @Test public void theFirstLiveListIsKeptAndUsedWhenTheBackendIsDownLater() {
        sessions.put("screen-b", "{\"ok\":true,\"status\":503}");
        directory().load();
        assertTrue(state.isFile());
        backendDown = true;
        now += 3600_000;
        Result r = directory().load();
        assertEquals("cache", r.source);
        assertEquals(Arrays.asList("phone", "share-screen-a", "share-screen-b"), ids(r));
        assertEquals(Group.OFF, r.items.get(2).group);
    }

    @Test public void anOlderServerWith404AndABadConfigAreTheSameAsOffline() {
        targetsStatus = 404;
        assertEquals(Arrays.asList("phone", "share"), ids(directory().load()));
        targetsStatus = 200;
        urlBroken = true;
        assertEquals("fallback", directory().load().source);
    }

    @Test public void unreadableTargetsAreOffline() {
        targetsBody = "<html>captive portal</html>";
        assertEquals("fallback", directory().load().source);
        targetsBody = "{\"targets\":\"nope\"}";
        assertEquals("fallback", directory().load().source);
    }

    @Test public void aFailedLoadDoesNotOverwriteTheCache() {
        directory().load();
        backendDown = true;
        directory().load();
        backendDown = false;
        targetsStatus = 500;
        directory().load();
        backendDown = true;
        assertEquals("cache", directory().load().source);
    }

    @Test public void staleCacheIsIgnored() {
        directory().load();
        backendDown = true;
        now += ShareDestinations.CACHE_MAX_MS + 1;
        assertEquals("fallback", directory().load().source);
    }

    @Test public void theLastDestinationIsRememberedAcrossLoadsAndCacheWrites() {
        directory().remember("share-screen-b");
        assertEquals("share-screen-b", directory().load().preselected().id);
        assertEquals("a later load keeps it", "share-screen-b", directory().load().preselected().id);
        backendDown = true;
        assertEquals("and offline too", "share-screen-b", directory().load().preselected().id);
    }

    @Test public void thePhoneCanBeRemembered() {
        directory().remember("phone");
        assertEquals("phone", directory().load().preselected().id);
    }

    @Test public void anIdThatIsNotADestinationIsNotRemembered() {
        directory().remember("../../x");
        directory().remember("");
        directory().remember(null);
        assertEquals("share-screen-a", directory().load().preselected().id);
        assertFalse(state.isFile() && state.length() > 0 && new String(read()).contains("../"));
    }

    @Test public void aCorruptStateFileIsTreatedAsEmpty() throws Exception {
        java.nio.file.Files.write(state.toPath(), "{{{".getBytes("UTF-8"));
        assertEquals("live", directory().load().source);
        assertTrue("and is replaced by a good one", directory().load().source.equals("live"));
    }

    @Test public void theSessionChecksAskForEachTargetOnceNotEveryLiveScreen() {
        directory().load();
        int sessionCalls = 0;
        for (String c : mediaCalls) if (c.contains("screen-session")) sessionCalls++;
        assertEquals(2, sessionCalls);
    }

    @Test public void aMediaServiceThatDoesNotAnswerInTimeIsNoLiveList() {
        ShareDirectory slow = new ShareDirectory(http, p -> "https://home.example" + p, request -> {
            Thread.sleep(20_000);
            return screensAnswer;
        }, state, () -> now, () -> null);
        long began = System.currentTimeMillis();
        Result r = slow.load();
        assertTrue("bounded by the check budget", System.currentTimeMillis() - began < ShareDirectory.CHECK_MS + 2500);
        assertEquals(Group.AVAILABLE, r.items.get(1).group);
    }

    private ShareDirectory withTargetsBudget(Http h, long ms) {
        return new ShareDirectory(h, p -> "https://home.example" + p, media, state, () -> now,
                () -> new Dest("share", "share", "Share", "", Group.AVAILABLE, false), ms);
    }

    /** A targets route that never answers (a captive network, a dead tunnel). */
    private Http hung(final java.util.concurrent.CountDownLatch release) {
        return new Http() {
            @Override public Reply get(String url) throws IOException {
                try { release.await(30, java.util.concurrent.TimeUnit.SECONDS); } catch (InterruptedException e) { throw new IOException("interrupted"); }
                throw new IOException("never answered");
            }
            @Override public Reply postJson(String url, String json) { throw new AssertionError(); }
            @Override public Reply postFile(String url, String contentType, File file, Map<String, String> headers) { throw new AssertionError(); }
        };
    }

    @Test public void aTargetsRouteThatNeverAnswersFallsThroughToTheCache() {
        directory().load();
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        long began = System.currentTimeMillis();
        Result r = withTargetsBudget(hung(release), 300).load();
        release.countDown();
        assertTrue("bounded by the targets budget", System.currentTimeMillis() - began < 3000);
        assertEquals("cache", r.source);
        assertEquals(Arrays.asList("phone", "share-screen-a", "share-screen-b"), ids(r));
    }

    @Test public void aTargetsRouteThatNeverAnswersWithNoCacheIsTheFallbackNotAnError() {
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        Result r = withTargetsBudget(hung(release), 300).load();
        release.countDown();
        assertEquals("fallback", r.source);
        assertEquals(Arrays.asList("phone", "share"), ids(r));
    }

    @Test public void theTargetsBudgetIsShorterThanTheShellsWaitAndTheWholeFitsIn() {
        assertTrue(ShareDirectory.TARGETS_MS <= 3000);
        assertTrue("the shell waits for the worst case plus a margin",
                ShareDirectory.TARGETS_MS + ShareDirectory.CHECK_MS + 2000 <= ShareDirectory.WORST_CASE_MS);
    }

    private byte[] read() {
        try { return java.nio.file.Files.readAllBytes(state.toPath()); } catch (IOException e) { return new byte[0]; }
    }

    @Test public void aServerThatDoesNotSayItCanPlayOnAPhoneIsNotOfferedThePhone() {
        targetsBody = "{\"defaultTarget\":\"screen-a\",\"targets\":[{\"id\":\"screen-a\",\"label\":\"Screen A\"}]}";
        assertEquals(Arrays.asList("share-screen-a"), ids(directory().load()));
    }

    @Test public void thePhoneIsKeptOfflineEvenWhenTheLastLiveAnswerHadThePhone() {
        directory().load();
        backendDown = true;
        Result r = directory().load();
        assertEquals("cache", r.source);
        assertEquals("phone", r.items.get(0).id);
    }
}
