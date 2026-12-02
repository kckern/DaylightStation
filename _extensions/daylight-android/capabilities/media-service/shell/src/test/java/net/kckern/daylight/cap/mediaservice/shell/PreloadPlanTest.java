package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.IntUnaryOperator;

import net.kckern.daylight.cap.mediaservice.shell.PreloadPlan.Kind;
import net.kckern.daylight.cap.mediaservice.shell.PreloadPlan.Mode;

public class PreloadPlanTest {
    private static final PreloadPlan.Limits L = PreloadPlan.Limits.defaults();
    private static final long MB = PreloadPlan.MB;

    /** In order, no repeat: i + 1 until the end. */
    private static IntUnaryOperator inOrder(int size) { return i -> i + 1 < size ? i + 1 : -1; }

    /** Repeat All: wraps. */
    private static IntUnaryOperator repeatAll(int size) { return i -> (i + 1) % size; }

    /** A shuffle permutation, as ExoPlayer's shuffled timeline answers next: the item after i in {@code order}. */
    private static IntUnaryOperator shuffled(int[] order, boolean wrap) {
        return i -> {
            for (int k = 0; k < order.length; k++) {
                if (order[k] != i) continue;
                if (k + 1 < order.length) return order[k + 1];
                return wrap ? order[0] : -1;
            }
            return -1;
        };
    }

    private static List<PreloadPlan.Item> items(Kind kind, int n) {
        List<PreloadPlan.Item> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(new PreloadPlan.Item("t" + i, kind, 200_000, true));
        return out;
    }

    private static List<Integer> indices(List<PreloadPlan.Target> ts, boolean mediaOnly) {
        List<Integer> out = new ArrayList<>();
        for (PreloadPlan.Target t : ts) if (!mediaOnly || t.media) out.add(t.index);
        return out;
    }

    @Test public void musicPreparesTheNextFiveTracksWhole() {
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.MUSIC, 20), 3, inOrder(20), Kind.MUSIC, Mode.FULL, L);
        assertEquals(Arrays.asList(4, 5, 6, 7, 8), indices(ts, true));
        for (PreloadPlan.Target t : ts) assertEquals(PreloadPlan.WHOLE, t.wantMs);
    }

    @Test public void theMusicCountIsConfigurable() {
        PreloadPlan.Limits two = new PreloadPlan.Limits(2, 3, 30, 512 * MB, "full");
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.MUSIC, 20), 0, inOrder(20), Kind.MUSIC, Mode.FULL, two);
        assertEquals(Arrays.asList(1, 2), indices(ts, true));
        // Covers still go three ahead, for the queue view's rows.
        assertEquals(Arrays.asList(1, 2, 3), indices(ts, false));
    }

    @Test public void theWindowStopsAtTheEndOfTheQueue() {
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.MUSIC, 5), 3, inOrder(5), Kind.MUSIC, Mode.FULL, L);
        assertEquals(Arrays.asList(4), indices(ts, false));
        assertTrue(PreloadPlan.plan(items(Kind.MUSIC, 5), 4, inOrder(5), Kind.MUSIC, Mode.FULL, L).isEmpty());
    }

    @Test public void shuffleFollowsThePlayersOwnOrder() {
        int[] order = { 7, 2, 9, 0, 4, 1, 8, 3, 6, 5 };
        // Playing 9 (third in the shuffle): next are 0, 4, 1, 8, 3, never 10, 11...
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.MUSIC, 10), 9, shuffled(order, false), Kind.MUSIC, Mode.FULL, L);
        assertEquals(Arrays.asList(0, 4, 1, 8, 3), indices(ts, true));
    }

    @Test public void repeatAllWrapsOnceAndNeverAsksTheCurrentItem() {
        assertEquals(Arrays.asList(3, 0, 1), PreloadPlan.order(2, repeatAll(4), 5, 4));
        // A queue of one repeated: nothing ahead but itself.
        assertTrue(PreloadPlan.order(0, repeatAll(1), 5, 1).isEmpty());
        // Shuffled with Repeat All: the wrap goes to the shuffle's first.
        int[] order = { 2, 0, 3, 1 };
        assertEquals(Arrays.asList(2, 0, 3), PreloadPlan.order(1, shuffled(order, true), 5, 4));
    }

    @Test public void aBookPreparesOnlyTheNextPartsFirstMinutes() {
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.LONG_FORM, 30), 4, inOrder(30), Kind.LONG_FORM, Mode.FULL, L);
        assertEquals(Arrays.asList(5), indices(ts, true));
        assertEquals(3 * 60_000L, ts.get(0).wantMs);
        // The parts after it get their covers only.
        assertEquals(Arrays.asList(5, 6, 7), indices(ts, false));
    }

    @Test public void aVideoPreparesTheNextItemsStartOnly() {
        List<PreloadPlan.Target> ts = PreloadPlan.plan(items(Kind.VIDEO, 10), 0, inOrder(10), Kind.VIDEO, Mode.FULL, L);
        assertEquals(Arrays.asList(1), indices(ts, true));
        assertEquals(30_000L, ts.get(0).wantMs);
    }

    @Test public void anHlsVideoOrAShareItemGetsItsCoverAndNoMedia() {
        List<PreloadPlan.Item> its = new ArrayList<>();
        its.add(new PreloadPlan.Item("now", Kind.VIDEO, 3_600_000, true));
        its.add(new PreloadPlan.Item("hls", Kind.VIDEO, 3_600_000, false));
        List<PreloadPlan.Target> ts = PreloadPlan.plan(its, 0, inOrder(2), Kind.VIDEO, Mode.FULL, L);
        assertEquals(1, ts.size());
        assertFalse(ts.get(0).media);
    }

    @Test public void eachItemIsPreparedByItsOwnKind() {
        List<PreloadPlan.Item> its = items(Kind.MUSIC, 4);
        its.set(2, new PreloadPlan.Item("talk", Kind.LONG_FORM, 3_000_000, true));
        List<PreloadPlan.Target> ts = PreloadPlan.plan(its, 0, inOrder(4), Kind.MUSIC, Mode.FULL, L);
        assertEquals(PreloadPlan.WHOLE, ts.get(0).wantMs);
        assertEquals(3 * 60_000L, ts.get(1).wantMs);
    }

    @Test public void leanShrinksTheWindowAndCoversHasNoMedia() {
        List<PreloadPlan.Target> lean = PreloadPlan.plan(items(Kind.MUSIC, 20), 0, inOrder(20), Kind.MUSIC, Mode.LEAN, L);
        assertEquals(Arrays.asList(1, 2), indices(lean, true));
        assertEquals(30_000L, lean.get(0).wantMs);
        List<PreloadPlan.Target> covers = PreloadPlan.plan(items(Kind.MUSIC, 20), 0, inOrder(20), Kind.MUSIC, Mode.COVERS, L);
        assertTrue(indices(covers, true).isEmpty());
        assertEquals(5, covers.size());
        assertTrue(PreloadPlan.plan(items(Kind.MUSIC, 20), 0, inOrder(20), Kind.MUSIC, Mode.OFF, L).isEmpty());
        // A lean video gets nothing.
        assertTrue(indices(PreloadPlan.plan(items(Kind.VIDEO, 3), 0, inOrder(3), Kind.VIDEO, Mode.LEAN, L), true).isEmpty());
    }

    @Test public void aSmallSongIsCachedWholeABigOneItsFirstTwoMinutes() {
        PreloadPlan.Target song = new PreloadPlan.Target(1, "s", Kind.MUSIC, true, PreloadPlan.WHOLE, 240_000);
        assertEquals(9 * MB, PreloadPlan.bytesFor(song, 9 * MB, L));
        PreloadPlan.Target set = new PreloadPlan.Target(1, "s", Kind.MUSIC, true, PreloadPlan.WHOLE, 3_600_000);
        long b = PreloadPlan.bytesFor(set, 400 * MB, L);
        assertEquals((long) Math.ceil(400 * MB * (120_000 / 3_600_000.0)), b);
        // No length from the server: up to the whole-file limit.
        assertEquals(PreloadPlan.WHOLE_MAX_BYTES, PreloadPlan.bytesFor(song, -1, L));
    }

    @Test public void aStartIsScaledByTheItemsLengthWithAFloor() {
        PreloadPlan.Target part = new PreloadPlan.Target(1, "p", Kind.LONG_FORM, true, 180_000, 3_600_000);
        assertEquals((long) Math.ceil(60 * MB * (180_000 / 3_600_000.0)), PreloadPlan.bytesFor(part, 60 * MB, L));
        // A tiny file: never less than the floor, never more than the file.
        assertEquals(100_000, PreloadPlan.bytesFor(part, 100_000, L));
        PreloadPlan.Target shortPart = new PreloadPlan.Target(1, "p", Kind.LONG_FORM, true, 180_000, 3_600_000);
        assertEquals(PreloadPlan.MIN_START_BYTES, PreloadPlan.bytesFor(shortPart, 2 * MB, L));
        // No duration or length: the fixed guesses.
        assertEquals(PreloadPlan.FALLBACK_LONG_FORM_BYTES, PreloadPlan.bytesFor(new PreloadPlan.Target(1, "p", Kind.LONG_FORM, true, 180_000, -1), -1, L));
        assertEquals(PreloadPlan.FALLBACK_VIDEO_BYTES, PreloadPlan.bytesFor(new PreloadPlan.Target(1, "v", Kind.VIDEO, true, 30_000, -1), -1, L));
    }

    @Test public void oneItemNeverTakesMoreThanAQuarterOfTheCache() {
        PreloadPlan.Limits small = new PreloadPlan.Limits(5, 3, 30, 32 * MB, "full");
        PreloadPlan.Target song = new PreloadPlan.Target(1, "s", Kind.MUSIC, true, PreloadPlan.WHOLE, 240_000);
        assertEquals(8 * MB, PreloadPlan.bytesFor(song, 30 * MB, small));
    }

    @Test public void conditionsShrinkOrStopIt() {
        long plenty = 50_000 * MB;
        assertEquals(Mode.FULL, PreloadPlan.mode(true, false, false, false, false, plenty, "full"));
        assertEquals(Mode.OFF, PreloadPlan.mode(false, false, false, false, false, plenty, "full"));
        assertEquals(Mode.COVERS, PreloadPlan.mode(true, false, false, false, false, 500 * MB, "full"));
        // Metered: the setting decides; the data saver always means covers.
        assertEquals(Mode.FULL, PreloadPlan.mode(true, true, false, false, false, plenty, "full"));
        assertEquals(Mode.LEAN, PreloadPlan.mode(true, true, false, false, false, plenty, "lean"));
        assertEquals(Mode.COVERS, PreloadPlan.mode(true, true, false, false, false, plenty, "covers"));
        assertEquals(Mode.COVERS, PreloadPlan.mode(true, true, true, false, false, plenty, "full"));
        // The data saver on Wi-Fi does not restrict an unmetered link.
        assertEquals(Mode.FULL, PreloadPlan.mode(true, false, true, false, false, plenty, "full"));
        // Low battery or battery saver: lean.
        assertEquals(Mode.LEAN, PreloadPlan.mode(true, false, false, true, false, plenty, "full"));
        assertEquals(Mode.LEAN, PreloadPlan.mode(true, false, false, false, true, plenty, "full"));
    }

    @Test public void limitsAreClamped() {
        PreloadPlan.Limits l = new PreloadPlan.Limits(99, -1, 9999, 0, null);
        assertEquals(20, l.musicCount);
        assertEquals(0, l.longFormMin);
        assertEquals(300, l.videoSec);
        assertEquals(MB, l.cacheBytes);
        assertEquals("full", l.metered);
        // Zero minutes for books: no media for the next part.
        assertTrue(indices(PreloadPlan.plan(items(Kind.LONG_FORM, 3), 0, inOrder(3), Kind.LONG_FORM, Mode.FULL, l), true).isEmpty());
    }

    @Test public void aTextKindDecidesThePreloadKind() {
        assertEquals("a single talk with no list", PreloadPlan.Kind.LONG_FORM, Preloader.kindOf(false, "talk", "", 600_000));
        assertEquals("a hymn from a list", PreloadPlan.Kind.MUSIC, Preloader.kindOf(false, "hymn", "text:hymn", 240_000));
        assertEquals(PreloadPlan.Kind.LONG_FORM, Preloader.kindOf(false, "poem", "", 63_000));
        assertEquals(PreloadPlan.Kind.VIDEO, Preloader.kindOf(true, "", "shows", 2_400_000));
        assertEquals("no text kind: the list rule", PreloadPlan.Kind.LONG_FORM, Preloader.kindOf(false, "", "talks", 240_000));
        assertEquals(PreloadPlan.Kind.MUSIC, Preloader.kindOf(false, "", "", 240_000));
    }
}
