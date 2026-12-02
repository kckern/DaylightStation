package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class TextAnchorsTest {
    @Test public void anchorsAreKeptPerItemAndRevAndRefuseDisorder() {
        TextAnchors a = new TextAnchors();
        assertTrue(a.put("x", "r", 3, 9_000));
        assertFalse(a.put("x", "r", 4, 8_000));      // would put blocks out of order (home refuses the same)
        assertEquals(Long.valueOf(9_000), a.of("x", "r").get(3));
        assertTrue(a.of("x", "other").isEmpty());
        JSONObject saved = a.toJson();
        assertEquals(Long.valueOf(9_000), TextAnchors.fromJson(saved).of("x", "r").get(3));
    }

    @Test public void equalTimesForTwoBlocksAreDisorderToo() {
        TextAnchors a = new TextAnchors();
        assertTrue(a.put("x", "r", 3, 9_000));
        assertFalse(a.put("x", "r", 5, 9_000));
        assertFalse(a.put("x", "r", 1, 9_500));      // an earlier block after a later one's start
        assertTrue(a.put("x", "r", 5, 12_000));
        assertTrue(a.put("x", "r", 4, 10_000));      // between the two
    }

    @Test public void theSameBlockAgainReplacesIt() {
        TextAnchors a = new TextAnchors();
        assertTrue(a.put("x", "r", 3, 9_000));
        assertTrue(a.put("x", "r", 4, 12_000));
        assertTrue(a.put("x", "r", 3, 11_000));       // newest per block; still before block 4
        assertEquals(Long.valueOf(11_000), a.of("x", "r").get(3));
        assertEquals(2, a.of("x", "r").size());
    }

    @Test public void homesOwnAnchorsAreCheckedToo() {
        TextAnchors a = new TextAnchors();
        long[] home = { -1, 5_000, -1, 20_000 };
        assertFalse(a.put("x", "r", 2, 4_000, home));  // before block 1's 5 s
        assertFalse(a.put("x", "r", 2, 21_000, home)); // after block 3's 20 s
        assertTrue(a.put("x", "r", 2, 9_000, home));
        assertTrue(a.put("x", "r", 3, 25_000, home)); // home's own block is replaced, not checked against
        assertTrue(a.of("x", "r").containsKey(2));
    }

    @Test public void aNewRevDropsTheOldOnes() {
        TextAnchors a = new TextAnchors();
        a.put("x", "r1", 3, 9_000);
        a.put("x", "r2", 1, 2_000);
        assertTrue(a.of("x", "r1").isEmpty());
        assertEquals(Long.valueOf(2_000), a.of("x", "r2").get(1));
    }

    @Test public void whatHomeHasIsDroppedAndAnOldRevGoes() {
        TextAnchors a = new TextAnchors();
        a.put("x", "r", 1, 2_000);
        a.put("x", "r", 3, 9_000);
        assertTrue(a.reconcile("x", "r", new long[] { 0, 2_000, -1, 8_000 }));
        assertEquals(1, a.of("x", "r").size());       // home has block 1; block 3 still waits
        assertEquals(Long.valueOf(9_000), a.of("x", "r").get(3));
        assertFalse(a.reconcile("x", "r", null));
        assertTrue(a.reconcile("x", "newer", null));  // the text changed: home dropped them too
        assertTrue(a.of("x", "r").isEmpty());
    }

    @Test public void removeAndClear() {
        TextAnchors a = new TextAnchors();
        a.put("x", "r", 1, 2_000);
        a.put("x", "r", 3, 9_000);
        assertFalse(a.remove("x", "r", 1, 2_500));   // not the anchor the refusal was about
        assertTrue(a.remove("x", "r", 1, 2_000));
        assertFalse(a.remove("x", "r", 1, 2_000));
        assertEquals(1, a.of("x", "r").size());
        assertTrue(a.clear("x"));
        assertTrue(a.of("x", "r").isEmpty());
        assertFalse(a.clear("x"));
    }

    @Test public void onlySoManyItemsAreHeldTheOldestGoFirst() {
        TextAnchors a = new TextAnchors();
        for (int i = 0; i <= TextAnchors.MAX_ITEMS; i++) a.put("i" + i, "r", 0, 1_000);
        assertTrue(a.of("i0", "r").isEmpty());
        assertFalse(a.of("i1", "r").isEmpty());
        assertFalse(a.of("i" + TextAnchors.MAX_ITEMS, "r").isEmpty());
    }

    @Test public void unreadableSavesAreEmpty() {
        assertTrue(TextAnchors.fromJson(null).of("x", "r").isEmpty());
        assertTrue(TextAnchors.parse("not json").of("x", "r").isEmpty());
        assertTrue(TextAnchors.parse(null).of("x", "r").isEmpty());
        TextAnchors a = new TextAnchors();
        a.put("x", "r", 2, 3_000);
        assertEquals(Long.valueOf(3_000), TextAnchors.parse(a.toJson().toString()).of("x", "r").get(2));
    }

    @Test public void badArgumentsAreRefused() {
        TextAnchors a = new TextAnchors();
        assertFalse(a.put("", "r", 1, 1_000));
        assertFalse(a.put("x", "", 1, 1_000));
        assertFalse(a.put("x", "r", -1, 1_000));
        assertFalse(a.put("x", "r", 1, -5));
    }
}
