package net.kckern.daylight.cap.quickinput;

import static org.junit.Assert.*;

import net.kckern.daylight.cap.quickinput.ShareDestinations.Cache;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Dest;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Group;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Result;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Screen;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Target;

import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class ShareDestinationsTest {
    private static final long NOW = 1_000_000_000L;
    private static final Dest FALLBACK = new Dest("share", "share", "Share", "", Group.AVAILABLE, false);

    private static List<Target> targets(String... idLabel) {
        List<Target> out = new ArrayList<>();
        for (int i = 0; i < idLabel.length; i += 2) out.add(new Target(idLabel[i], idLabel[i + 1]));
        return out;
    }

    private static Screen on(String id, String name) { return new Screen(id, name, "shield-tv", false); }
    private static Screen off(String id, String name) { return new Screen(id, name, "shield-tv", true); }

    private static List<String> ids(Result r) {
        List<String> out = new ArrayList<>();
        for (Dest d : r.items) out.add(d.id);
        return out;
    }

    private static Result merge(List<Target> t, String def, List<Screen> live, Cache cache, String last) {
        return ShareDestinations.merge(t, def, live, cache, last, NOW, FALLBACK);
    }

    @Test public void thisPhoneIsFirstThenAvailableScreensThenOffOnes() {
        Result r = merge(targets("screen-a", "Screen A", "screen-b", "Screen B", "screen-c", "Screen C"), "screen-a",
                Arrays.asList(on("screen-c", "C"), off("screen-a", "A"), on("screen-b", "B")), null, null);
        assertEquals(Arrays.asList("phone", "share-screen-b", "share-screen-c", "share-screen-a"), ids(r));
        assertEquals(Group.PHONE, r.items.get(0).group);
        assertEquals("This phone", r.items.get(0).label);
        assertEquals(Group.AVAILABLE, r.items.get(1).group);
        assertEquals(Group.OFF, r.items.get(3).group);
        assertEquals("live", r.source);
        assertEquals(1, r.offCount());
    }

    @Test public void onlyTargetsThatAreAlsoLiveScreensAreAvailable_theIntersection() {
        // screen-x is a live screen with no share route: it is never offered.
        Result r = merge(targets("screen-a", "Screen A"), "screen-a",
                Arrays.asList(on("screen-a", "A"), on("screen-x", "X")), null, null);
        assertEquals(Arrays.asList("phone", "share-screen-a"), ids(r));
    }

    @Test public void aTargetMissingFromTheLiveListIsOffNotDropped() {
        Result r = merge(targets("screen-a", "Screen A", "screen-b", "Screen B"), "screen-a",
                Collections.singletonList(on("screen-b", "B")), null, null);
        assertEquals(Arrays.asList("phone", "share-screen-b", "share-screen-a"), ids(r));
        assertEquals(Group.OFF, r.items.get(2).group);
    }

    @Test public void theBackendLabelWinsThenTheScreenNameThenTheId() {
        Result r = merge(targets("screen-a", "Living room", "screen-b", "", "screen-c", ""), "screen-a",
                Arrays.asList(on("screen-a", "Other"), on("screen-b", "Den"), on("screen-c", "")), null, null);
        assertEquals("Living room", r.items.get(1).label);
        assertEquals("Den", r.items.get(2).label);
        assertEquals("screen-c", r.items.get(3).label);
    }

    @Test public void theScreenTypeIsKeptForTheIcon() {
        Result r = merge(targets("screen-a", "A"), null, Collections.singletonList(on("screen-a", "A")), null, null);
        assertEquals("shield-tv", r.items.get(1).type);
    }

    @Test public void withNoLiveListEveryTargetIsAvailableBecauseNothingSaysOtherwise() {
        Result r = merge(targets("screen-a", "A", "screen-b", "B"), "screen-a", null, null, null);
        assertEquals(Arrays.asList("phone", "share-screen-a", "share-screen-b"), ids(r));
        assertEquals(Group.AVAILABLE, r.items.get(2).group);
    }

    @Test public void theRememberedDestinationIsPreselected() {
        Result r = merge(targets("screen-a", "A", "screen-b", "B"), "screen-a",
                Arrays.asList(on("screen-a", "A"), on("screen-b", "B")), null, "share-screen-b");
        assertEquals("share-screen-b", r.preselected().id);
        int n = 0;
        for (Dest d : r.items) if (d.preselected) n++;
        assertEquals("exactly one is preselected", 1, n);
    }

    @Test public void thePhoneCanBeTheRememberedOne() {
        Result r = merge(targets("screen-a", "A"), "screen-a", Collections.singletonList(on("screen-a", "A")), null, "phone");
        assertEquals("phone", r.preselected().id);
    }

    @Test public void aRememberedScreenThatIsOffOrGoneFallsBackToTheDefaultTarget() {
        List<Screen> live = Arrays.asList(off("screen-b", "B"), on("screen-a", "A"));
        assertEquals("share-screen-a", merge(targets("screen-a", "A", "screen-b", "B"), "screen-a", live, null, "share-screen-b").preselected().id);
        assertEquals("share-screen-a", merge(targets("screen-a", "A", "screen-b", "B"), "screen-a", live, null, "share-gone").preselected().id);
    }

    @Test public void withNoDefaultOrItOffTheFirstAvailableIsPreselected() {
        List<Screen> live = Arrays.asList(off("screen-a", "A"), on("screen-b", "B"));
        assertEquals("share-screen-b", merge(targets("screen-a", "A", "screen-b", "B"), "screen-a", live, null, null).preselected().id);
        assertEquals("share-screen-b", merge(targets("screen-a", "A", "screen-b", "B"), null, live, null, null).preselected().id);
    }

    @Test public void withEverythingOffThePhoneIsPreselected() {
        Result r = merge(targets("screen-a", "A"), "screen-a", Collections.<Screen>emptyList(), null, null);
        assertEquals("phone", r.preselected().id);
    }

    @Test public void noTargetsMeansOnlyThePhone() {
        Result r = merge(new ArrayList<Target>(), null, Collections.<Screen>emptyList(), null, null);
        assertEquals(Collections.singletonList("phone"), ids(r));
        assertTrue(r.items.get(0).preselected);
    }

    @Test public void aTargetIdThatCannotBeADestinationIdIsLeftOut() {
        String tooLong = "screen-with-a-very-long-identifier-0123456789";
        Result r = merge(targets("Screen_A", "Bad", tooLong, "Long", "screen-ok", "Ok"), null, null, null, null);
        assertEquals(Arrays.asList("phone", "share-screen-ok"), ids(r));
    }

    @Test public void aDuplicateTargetIsListedOnce() {
        Result r = merge(targets("screen-a", "A", "screen-a", "Again"), null, null, null, null);
        assertEquals(Arrays.asList("phone", "share-screen-a"), ids(r));
    }

    // ── offline ───────────────────────────────────────────────────────────────

    private static Cache cached(long savedAt) {
        List<Dest> items = new ArrayList<>();
        items.add(new Dest("phone", "phone", "This phone", "", Group.PHONE, false));
        items.add(new Dest("share-screen-a", "screen-a", "Screen A", "shield-tv", Group.AVAILABLE, false));
        items.add(new Dest("share-screen-b", "screen-b", "Screen B", "shield-tv", Group.OFF, false));
        return new Cache(savedAt, items);
    }

    @Test public void withTheBackendUnavailableTheCachedListIsUsedAsItWas() {
        Result r = merge(null, null, null, cached(NOW - 60_000), null);
        assertEquals(Arrays.asList("phone", "share-screen-a", "share-screen-b"), ids(r));
        assertEquals("cache", r.source);
        assertEquals(Group.OFF, r.items.get(2).group);
        assertEquals("share-screen-a", r.preselected().id);
    }

    @Test public void theCacheHonoursTheRememberedDestination() {
        assertEquals("phone", merge(null, null, null, cached(NOW - 1), "phone").preselected().id);
    }

    @Test public void aStaleCacheIsNotUsed() {
        Result r = merge(null, null, null, cached(NOW - ShareDestinations.CACHE_MAX_MS - 1), null);
        assertEquals("fallback", r.source);
        assertEquals(Arrays.asList("phone", "share"), ids(r));
    }

    @Test public void aCacheSavedInTheNearFutureIsTrustedForAClockSetBack() {
        assertEquals("cache", merge(null, null, null, cached(NOW + 60_000), null).source);
        assertEquals("cache", merge(null, null, null, cached(NOW + ShareDestinations.CLOCK_SKEW_MS), null).source);
    }

    @Test public void aCacheSavedFarInTheFutureIsNotTrusted() {
        assertEquals("fallback", merge(null, null, null, cached(NOW + ShareDestinations.CLOCK_SKEW_MS + 1), null).source);
    }

    @Test public void theBackendsDefaultIsKeptWithTheCacheSoOfflinePreselectStillPrefersIt() throws Exception {
        Result live = merge(targets("screen-a", "A", "screen-b", "B"), "screen-b",
                Arrays.asList(on("screen-a", "A"), on("screen-b", "B")), null, null);
        assertEquals("share-screen-b", live.preselected().id);
        Cache c = Cache.fromJson(live.toCache(NOW).toJson().toString());
        Result offline = ShareDestinations.merge(null, null, null, c, null, NOW + 1000, FALLBACK);
        assertEquals("cache", offline.source);
        assertEquals("share-screen-b", offline.preselected().id);
        assertEquals("the remembered one still wins", "share-screen-a",
                ShareDestinations.merge(null, null, null, c, "share-screen-a", NOW + 1000, FALLBACK).preselected().id);
    }

    @Test public void twoTargetsWithTheSameLabelAreToldApart() {
        Result r = merge(targets("screen-a", "Living room", "screen-b", "Living room", "screen-c", "Office"), "screen-a",
                Arrays.asList(new Screen("screen-a", "A", "shield-tv", false), new Screen("screen-b", "B", "tablet", false),
                        new Screen("screen-c", "C", "shield-tv", false)), null, null);
        assertEquals("This phone", r.items.get(0).label);
        assertEquals("Living room (shield-tv)", r.items.get(1).label);
        assertEquals("Living room (tablet)", r.items.get(2).label);
        assertEquals("a unique label is left alone", "Office", r.items.get(3).label);
    }

    @Test public void twoSameLabelsOfTheSameTypeUseTheTargetId() {
        Result r = merge(targets("screen-a", "Living room", "screen-b", "living room"), null,
                Arrays.asList(on("screen-a", "A"), on("screen-b", "B")), null, null);
        assertEquals("Living room (screen-a)", r.items.get(1).label);
        assertEquals("living room (screen-b)", r.items.get(2).label);
    }

    @Test public void aCacheOnTheLastDayIsStillUsed() {
        assertEquals("cache", merge(null, null, null, cached(NOW - ShareDestinations.CACHE_MAX_MS), null).source);
    }

    @Test public void withNothingCachedTheStaticFallbackStillQueuesAShare() {
        Result r = merge(null, null, null, null, null);
        assertEquals("fallback", r.source);
        assertEquals(Arrays.asList("phone", "share"), ids(r));
        assertEquals("share", r.preselected().id);
    }

    @Test public void withNoFallbackConfiguredOnlyThePhoneIsLeft() {
        Result r = ShareDestinations.merge(null, null, null, null, null, NOW, null);
        assertEquals(Collections.singletonList("phone"), ids(r));
    }

    @Test public void aLiveListIsSavedAsTheNextCacheWithoutTheOfflineSource() {
        Result r = merge(targets("screen-a", "A"), "screen-a", Collections.singletonList(on("screen-a", "A")), null, null);
        Cache c = r.toCache(NOW);
        assertEquals(NOW, c.savedAtMs);
        assertEquals(Arrays.asList("phone", "share-screen-a"), ids(ShareDestinations.merge(null, null, null, c, null, NOW, FALLBACK)));
    }

    @Test public void aCacheReadFromTheWrongShapeIsNothing() {
        assertNull(Cache.fromJson("not json"));
        assertNull(Cache.fromJson("{}"));
    }

    @Test public void aCacheRoundTripsAndDropsMalformedRows() throws Exception {
        Cache c = Cache.fromJson(cached(42).toJson().toString());
        assertEquals(42, c.savedAtMs);
        assertEquals(3, c.items.size());
        assertEquals(Group.OFF, c.items.get(2).group);
        JSONObject odd = cached(42).toJson();
        odd.getJSONArray("items").put(new JSONObject().put("id", "has space").put("group", "available"));
        odd.getJSONArray("items").put(new JSONObject().put("id", "share-x").put("group", "elsewhere"));
        assertEquals("a bad id or group is skipped", 3, Cache.fromJson(odd.toString()).items.size());
    }

    // ── the answer ────────────────────────────────────────────────────────────

    @Test public void theAnswerCarriesGroupAndPreselectedForEachDestination() throws Exception {
        Result r = merge(targets("screen-a", "A", "screen-b", "B"), "screen-a",
                Arrays.asList(on("screen-a", "A"), off("screen-b", "B")), null, null);
        JSONObject answer = r.toAnswer();
        assertTrue(answer.getBoolean("ok"));
        assertEquals("live", answer.getString("source"));
        assertEquals(1, answer.getInt("offCount"));
        org.json.JSONArray list = answer.getJSONArray("destinations");
        assertEquals(3, list.length());
        JSONObject a = list.getJSONObject(1);
        assertEquals("share-screen-a", a.getString("id"));
        assertEquals("screen-a", a.getString("target"));
        assertEquals("A", a.getString("label"));
        assertEquals("shield-tv", a.getString("type"));
        assertEquals("available", a.getString("group"));
        assertTrue(a.getBoolean("preselected"));
        assertEquals("off", list.getJSONObject(2).getString("group"));
        assertEquals("phone", list.getJSONObject(0).getString("group"));
    }

    @Test public void theLegacyTargetsAnswerIsTheQueueableOnesAvailableFirstThenOff() throws Exception {
        Result r = merge(targets("screen-a", "A", "screen-b", "B"), null,
                Arrays.asList(off("screen-a", "A"), on("screen-b", "B")), null, null);
        org.json.JSONArray t = r.toLegacy().getJSONArray("targets");
        assertEquals(2, t.length());
        assertEquals("share-screen-b", t.getJSONObject(0).getString("id"));
        assertEquals("share-screen-a", t.getJSONObject(1).getString("id"));
        assertEquals("B", t.getJSONObject(0).getString("label"));
    }

    /** The server says in /targets whether it can play on a phone; a live answer without that leaves This phone out. */
    @Test public void aLiveAnswerThatDoesNotOfferThePhoneLeavesItOut() {
        Result r = ShareDestinations.merge(targets("screen-a", "Screen A"), "screen-a", Arrays.asList(on("screen-a", "A")), null, null, NOW, FALLBACK, false);
        assertEquals(Arrays.asList("share-screen-a"), ids(r));
        assertEquals("share-screen-a", r.preselected().id);
        Result with = ShareDestinations.merge(targets("screen-a", "Screen A"), "screen-a", Arrays.asList(on("screen-a", "A")), null, null, NOW, FALLBACK, true);
        assertEquals(Arrays.asList("phone", "share-screen-a"), ids(with));
    }

    @Test public void aCachedOrOfflineListKeepsThePhoneWhateverTheFlag() {
        Cache c = new Cache(NOW, Arrays.asList(new Dest("share-screen-a", "screen-a", "Screen A", "", Group.AVAILABLE, false)));
        assertEquals(Arrays.asList("phone", "share-screen-a"), ids(ShareDestinations.merge(null, null, null, c, null, NOW, FALLBACK, false)));
        assertEquals("phone", ids(ShareDestinations.merge(null, null, null, null, null, NOW, FALLBACK, false)).get(0));
    }

    @Test public void aLiveAnswerWithNoTargetsAndNoPhoneStillHasSomethingToPick() {
        Result r = ShareDestinations.merge(targets(), null, null, null, null, NOW, FALLBACK, false);
        assertFalse(r.items.isEmpty());
        assertNotNull(r.preselected());
    }

    /** The device file's "Share" line would read "Play on Share": it is the default screen. */
    @Test public void theStaticFallbackIsCalledTheDefaultScreen() {
        Result r = ShareDestinations.merge(null, null, null, null, null, NOW, FALLBACK);
        assertEquals("Default screen", r.items.get(1).label);
        assertEquals("share", r.items.get(1).id);
    }
}
