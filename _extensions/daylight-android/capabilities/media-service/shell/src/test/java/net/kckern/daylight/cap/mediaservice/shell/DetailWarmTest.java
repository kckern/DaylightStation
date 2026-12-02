package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.IntUnaryOperator;

import net.kckern.daylight.cap.mediaservice.shell.PreloadPlan.Kind;
import net.kckern.daylight.cap.mediaservice.shell.PreloadPlan.Mode;

public class DetailWarmTest {
    private static DetailWarm.Item item(String id, Kind kind) { return new DetailWarm.Item(id, kind); }

    @Test public void theMusicWindowIsWarmedNearestFirst() {
        List<String> ids = DetailWarm.candidates(Arrays.asList(item("plex:2", Kind.MUSIC), item("plex:3", Kind.MUSIC),
                item("plex:4", Kind.LONG_FORM)), Mode.FULL);
        assertEquals(Arrays.asList("plex:2", "plex:3", "plex:4"), ids);
    }

    @Test public void noVideoNoBareIdsNoDuplicates() {
        List<String> ids = DetailWarm.candidates(Arrays.asList(item("plex:9", Kind.VIDEO), item("", Kind.MUSIC),
                item("radio", Kind.MUSIC), item("plex:5", Kind.MUSIC), item("plex:5", Kind.MUSIC)), Mode.FULL);
        assertEquals(Arrays.asList("plex:5"), ids);
    }

    @Test public void coversOnlyStillWarmsTheDetailButOffDoesNot() {
        List<DetailWarm.Item> w = Arrays.asList(item("plex:2", Kind.MUSIC));
        assertEquals(1, DetailWarm.candidates(w, Mode.COVERS).size());
        assertEquals(1, DetailWarm.candidates(w, Mode.LEAN).size());
        assertTrue(DetailWarm.candidates(w, Mode.OFF).isEmpty());
    }

    @Test public void theWarmListFollowsThePlansWindowInShuffleOrder() {
        // The preloader's window (PreloadPlan) is what is warmed: five tracks ahead in the player's order.
        int[] order = { 3, 0, 4, 1, 2, 6, 5 };
        IntUnaryOperator next = i -> { for (int k = 0; k + 1 < order.length; k++) if (order[k] == i) return order[k + 1]; return -1; };
        List<PreloadPlan.Item> items = new ArrayList<>();
        for (int i = 0; i < 7; i++) items.add(new PreloadPlan.Item("k" + i, Kind.MUSIC, 200_000, true));
        List<DetailWarm.Item> window = new ArrayList<>();
        for (PreloadPlan.Target t : PreloadPlan.plan(items, 3, next, Kind.MUSIC, Mode.COVERS, PreloadPlan.Limits.defaults())) {
            window.add(item("plex:" + t.index, t.kind));
        }
        assertEquals(Arrays.asList("plex:0", "plex:4", "plex:1", "plex:2", "plex:6"), DetailWarm.candidates(window, Mode.COVERS));
    }

    @Test public void aTrackAskedLatelyIsNotAskedAgain() {
        DetailWarm w = new DetailWarm();
        assertEquals(Arrays.asList("a", "b"), w.due(Arrays.asList("a", "b"), 0));
        assertEquals(Arrays.asList("c"), w.due(Arrays.asList("a", "b", "c"), 1000));
        // After half the payload's hour it is asked again, so a warm answer is never about to expire.
        assertEquals(Arrays.asList("a", "b"), w.due(Arrays.asList("a", "b"), DetailWarm.AGAIN_MS));
    }

    @Test public void aFailedAskMayBeAskedAgain() {
        DetailWarm w = new DetailWarm();
        w.due(Arrays.asList("a"), 0);
        w.failed("a");
        assertEquals(Arrays.asList("a"), w.due(Arrays.asList("a"), 10));
    }

    @Test public void theLedgerIsBounded() {
        DetailWarm w = new DetailWarm();
        List<String> many = new ArrayList<>();
        for (int i = 0; i <= DetailWarm.MAX; i++) many.add("plex:" + i);
        w.due(many, 0);
        // The oldest fell out of the ledger: it is due again.
        assertEquals(Arrays.asList("plex:0"), w.due(Arrays.asList("plex:0"), 10));
    }
    // ── text (readalong, spec 5.7): asked with the waveform and lyrics, for the next text item ──

    @Test public void aTextItemAlsoWarmsItsText() {
        List<DetailWarm.Ask> asks = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("readalong:scripture/a/1", Kind.LONG_FORM, "scripture"),
                new DetailWarm.Item("plex:2", Kind.MUSIC, "")), Mode.FULL);
        assertEquals(Arrays.asList("levels", "lyrics", "text"), asks.get(0).what);
        assertEquals(Arrays.asList("levels", "lyrics"), asks.get(1).what);
    }

    @Test public void aTalkWarmsItsTextEvenThoughItHasAPicture() {
        List<DetailWarm.Ask> asks = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("talk:a/b/1", Kind.LONG_FORM, "talk")), Mode.LEAN);
        assertEquals(Arrays.asList("text"), asks.get(0).what);   // no waveform or lyrics for a talk
    }

    @Test public void onlyTheNextTextItemsTextIsWarmed() {
        // A hymn playlist's window is several hymns: one text in flight at a time, the nearest first.
        List<DetailWarm.Ask> asks = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("plex:1", Kind.MUSIC, ""),
                new DetailWarm.Item("singalong:hymn/2", Kind.MUSIC, "hymn"), new DetailWarm.Item("singalong:hymn/3", Kind.MUSIC, "hymn")), Mode.FULL);
        assertEquals(3, asks.size());
        assertEquals(Arrays.asList("levels", "lyrics"), asks.get(0).what);
        assertEquals("singalong:hymn/2", asks.get(1).id);
        assertEquals(Arrays.asList("levels", "lyrics", "text"), asks.get(1).what);
        assertEquals(Arrays.asList("levels", "lyrics"), asks.get(2).what);
    }

    @Test public void asksFollowTheCandidatesRules() {
        List<DetailWarm.Ask> asks = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("plex:9", Kind.VIDEO, ""),
                new DetailWarm.Item("bare", Kind.MUSIC, "poem"), new DetailWarm.Item("readalong:poetry/r/01", Kind.LONG_FORM, "poem"),
                new DetailWarm.Item("readalong:poetry/r/01", Kind.LONG_FORM, "poem")), Mode.COVERS);
        assertEquals(1, asks.size());
        assertEquals(Arrays.asList("levels", "lyrics", "text"), asks.get(0).what);
        assertTrue(DetailWarm.asks(Arrays.asList(new DetailWarm.Item("talk:a/b/1", Kind.LONG_FORM, "talk")), Mode.OFF).isEmpty());
        assertTrue(DetailWarm.asks(null, Mode.FULL).isEmpty());
    }

    @Test public void theTextHasItsOwnLedger() {
        // An item first warmed when it was not the next text item still gets its text when it becomes the next.
        DetailWarm w = new DetailWarm();
        DetailWarm.Ask early = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("x:1", Kind.MUSIC, "")), Mode.FULL).get(0);
        assertEquals(1, w.dueAsks(Arrays.asList(early), 0).size());
        DetailWarm.Ask later = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("x:1", Kind.MUSIC, "hymn")), Mode.FULL).get(0);
        List<DetailWarm.Ask> due = w.dueAsks(Arrays.asList(later), 1000);
        assertEquals(1, due.size());
        assertEquals(Arrays.asList("text"), due.get(0).what);
        // Asked: neither part again until AGAIN_MS.
        assertTrue(w.dueAsks(Arrays.asList(later), 2000).isEmpty());
        assertEquals(Arrays.asList("levels", "lyrics", "text"), w.dueAsks(Arrays.asList(later), 1000 + DetailWarm.AGAIN_MS).get(0).what);
    }

    @Test public void aFailedTextMayBeAskedAgainAlone() {
        DetailWarm w = new DetailWarm();
        DetailWarm.Ask a = DetailWarm.asks(Arrays.asList(new DetailWarm.Item("readalong:scripture/a/1", Kind.LONG_FORM, "scripture")), Mode.FULL).get(0);
        w.dueAsks(Arrays.asList(a), 0);
        w.failedText(a.id);
        List<DetailWarm.Ask> due = w.dueAsks(Arrays.asList(a), 10);
        assertEquals(1, due.size());
        assertEquals(Arrays.asList("text"), due.get(0).what);
    }
}
