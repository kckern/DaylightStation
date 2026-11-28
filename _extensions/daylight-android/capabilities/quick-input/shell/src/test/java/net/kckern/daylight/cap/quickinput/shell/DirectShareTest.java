package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import net.kckern.daylight.cap.quickinput.shell.ShareActivity.Group;
import net.kckern.daylight.cap.quickinput.shell.ShareActivity.Target;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Direct Share: the screens in the top row of Android's share sheet, one tap from sending. */
public class DirectShareTest {
    private static List<Target> targets() {
        return Arrays.asList(
                new Target("phone", "This phone", Group.PHONE, "", false),
                new Target("share-office", "Office", Group.AVAILABLE, "shield-tv", true),
                new Target("share-living", "Living room", Group.AVAILABLE, "shield-tv", false),
                new Target("share-kitchen", "Kitchen", Group.AVAILABLE, "tablet", false),
                new Target("share-den", "Den", Group.AVAILABLE, "shield-tv", false),
                new Target("share-garage", "Garage", Group.OFF, "tv", false));
    }

    private static List<String> ids(List<DirectShare.Entry> list) {
        List<String> out = new ArrayList<>();
        for (DirectShare.Entry e : list) out.add(e.id);
        return out;
    }

    @Test public void oneShortcutPerPlayableTargetInTheListsOrderCappedAtFour() {
        List<DirectShare.Entry> list = DirectShare.shortcuts(targets(), new HashMap<>(), DirectShare.CAP);
        assertEquals(4, list.size());
        assertEquals(Arrays.asList("send:phone", "send:share-office", "send:share-living", "send:share-kitchen"), ids(list));
        assertEquals("This phone", list.get(0).label);
        assertEquals("Office", list.get(1).label);
        for (DirectShare.Entry e : list) assertFalse(e.label.toLowerCase().contains("daylight"));
    }

    /** A sleeping screen is wakeable (a share wakes it): it is published too, after the ones that are on. */
    @Test public void aScreenThatIsOffIsPublishedAfterTheOnesThatAreOn() {
        List<DirectShare.Entry> all = DirectShare.shortcuts(targets(), new HashMap<>(), 10);
        assertEquals(6, all.size());
        assertEquals("send:share-garage", all.get(5).id);
        List<Target> offFirst = Arrays.asList(
                new Target("share-tv", "Office TV", Group.OFF, "shield-tv", false),
                new Target("share-den", "Den", Group.AVAILABLE, "shield-tv", false));
        assertEquals(Arrays.asList("send:share-den", "send:share-tv"), ids(DirectShare.shortcuts(offFirst, new HashMap<>(), 4)));
    }

    @Test public void aSleepingOfficeTvUsedMostRanksFirstEvenThoughItIsOff() {
        Map<String, Long> used = new HashMap<>();
        used.put("send:share-garage", 500L);
        assertEquals("send:share-garage", DirectShare.shortcuts(targets(), used, 4).get(0).id);
    }

    @Test public void theMostRecentlyUsedRanksFirstAndTiesKeepTheListsOrder() {
        Map<String, Long> used = new HashMap<>();
        used.put("send:share-den", 300L);
        used.put("send:share-kitchen", 200L);
        List<DirectShare.Entry> list = DirectShare.shortcuts(targets(), used, 3);
        assertEquals(Arrays.asList("send:share-den", "send:share-kitchen", "send:phone"), ids(list));
        assertTrue("ranks fall as the list does, for the system's ordering", list.get(0).rank < list.get(1).rank);
    }

    @Test public void theIdsAreStableAcrossRefreshes() {
        assertEquals(ids(DirectShare.shortcuts(targets(), new HashMap<>(), 4)), ids(DirectShare.shortcuts(targets(), new HashMap<>(), 4)));
    }

    @Test public void aShortcutIdResolvesToItsTargetAndAnythingElseFallsBackToTheFullSheet() {
        assertEquals("share-living", DirectShare.resolve("send:share-living", targets()).id);
        assertEquals("phone", DirectShare.resolve("send:phone", targets()).id);
        assertEquals("a screen that is off can still be picked: a share wakes it", "share-garage", DirectShare.resolve("send:share-garage", targets()).id);
        assertNull("a screen that is gone", DirectShare.resolve("send:share-attic", targets()));
        assertNull("not ours", DirectShare.resolve("contact:12", targets()));
        assertNull(DirectShare.resolve(null, targets()));
        assertNull(DirectShare.resolve("send:", targets()));
        assertNull(DirectShare.resolve("send:share-office", new ArrayList<>()));
    }

    @Test public void theLastUsedMapSurvivesAsJsonAndStaysSmall() {
        Map<String, Long> used = new HashMap<>();
        used = DirectShare.touch(used, "send:share-office", 100);
        used = DirectShare.touch(used, "send:phone", 200);
        Map<String, Long> back = DirectShare.parse(DirectShare.toJson(used));
        assertEquals(Long.valueOf(200), back.get("send:phone"));
        assertEquals(Long.valueOf(100), back.get("send:share-office"));
        for (int i = 0; i < 40; i++) used = DirectShare.touch(used, "send:share-" + i, 1000 + i);
        assertTrue(used.size() <= DirectShare.KEEP);
        assertTrue("the newest are kept", used.containsKey("send:share-39"));
        assertTrue(DirectShare.parse("not json").isEmpty());
        assertTrue(DirectShare.parse(null).isEmpty());
    }

    @Test public void theShortcutsIconIsByTheScreensType() {
        assertEquals("phone", DirectShare.iconKey("phone", Group.PHONE));
        assertEquals("tablet", DirectShare.iconKey("tablet", Group.AVAILABLE));
        assertEquals("tv", DirectShare.iconKey("shield-tv", Group.AVAILABLE));
        assertEquals("tv", DirectShare.iconKey("", Group.AVAILABLE));
    }

    @Test public void theShareTargetXmlNamesTheCategoryAndTheSheet() throws Exception {
        String xml = new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get("src/main/res/xml/share_shortcuts.xml")), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(xml.contains("<share-target"));
        assertTrue(xml.contains("android:targetClass=\"net.kckern.daylight.cap.quickinput.shell.ShareActivity\""));
        assertTrue(xml.contains("android:mimeType=\"text/plain\""));
        assertTrue(xml.contains("android:name=\"" + DirectShare.CATEGORY + "\""));
    }
}
