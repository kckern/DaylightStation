package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * When each block of a text is read (spec 4.3), and which block is marked at a position.
 * Pure; recomputed in Now playing, so {@link Marks#indexAt} is a binary search.
 *
 * Known points (home's starts when measured or anchored, overlaid with this phone's own
 * anchors, which win) pin their blocks; every span between them, and the lead-in before the
 * first and the tail after the last, is shared out by weight: {@code chars + 12} per block,
 * plus 30 for a block that follows a heading; a hymn's stanzas share equally.
 */
final class TextTiming {
    private TextTiming() { }

    static final long LEAD_MS = 250, MERGE_MS = 1500;
    static final int PAUSE_END = 12, PAUSE_AFTER_HEADING = 30;

    /** One start per block (-1 for headings and notes), or null when the duration is unknown. local: anchors made on this phone (block → ms). */
    static long[] starts(TextModel m, long durationMs, Map<Integer, Long> local) {
        if (m == null || durationMs <= 0) return null;
        int n = m.blocks.size();
        long[] out = new long[n];
        Arrays.fill(out, -1);
        long[] weight = weights(m);
        List<Integer> timed = new ArrayList<>();
        for (int i = 0; i < n; i++) if (m.blocks.get(i).timed()) timed.add(i);
        if (timed.isEmpty()) return out;

        // known points, block order, strictly increasing times
        long[] known = new long[n];
        Arrays.fill(known, -1);
        boolean[] mine = new boolean[n];
        if (m.homeStarts != null && m.source != TextModel.Source.ESTIMATED) {
            for (int i : timed) known[i] = clamp(m.homeStarts[i], durationMs);
        }
        if (local != null) {
            for (Map.Entry<Integer, Long> e : local.entrySet()) {
                Integer b = e.getKey();
                Long t = e.getValue();
                if (b == null || t == null || b < 0 || b >= n || !m.blocks.get(b).timed() || t < 0) continue;
                known[b] = clamp(t, durationMs);
                mine[b] = true;
            }
        }
        dropContradictions(timed, known, mine);

        // spans: [point, next point) and the lead-in before the first, the tail after the last
        // a lead-in and tail that leave no room (a wrong manifest value, a short clip) are ignored
        boolean room = m.leadInMs + m.tailMs < durationMs;
        long end = room ? durationMs - m.tailMs : durationMs;
        long spanStart = room ? m.leadInMs : 0;
        int spanFrom = 0;                       // index into timed
        for (int k = 0; k < timed.size(); k++) {
            int b = timed.get(k);
            if (known[b] < 0) continue;
            fill(out, timed, weight, spanFrom, k, Math.min(spanStart, known[b]), known[b]);
            spanStart = known[b];
            spanFrom = k;
        }
        fill(out, timed, weight, spanFrom, timed.size(), spanStart, Math.max(spanStart, end));
        return out;
    }

    /** Blocks timed[from..to) share [start, end): each starts at start plus its share of the weight before it, rounded down. */
    private static void fill(long[] out, List<Integer> timed, long[] weight, int from, int to, long start, long end) {
        if (from >= to) return;
        long total = 0;
        for (int k = from; k < to; k++) total += weight[timed.get(k)];
        long length = Math.max(0, end - start), before = 0;
        for (int k = from; k < to; k++) {
            int b = timed.get(k);
            out[b] = total <= 0 ? start : start + before * length / total;
            before += weight[b];
        }
    }

    private static long[] weights(TextModel m) {
        long[] w = new long[m.blocks.size()];
        boolean afterHeading = false;
        for (int i = 0; i < w.length; i++) {
            TextModel.Block b = m.blocks.get(i);
            if (b.heading()) { afterHeading = true; continue; }
            if (!b.timed()) continue;           // notes leave the heading pause where it is
            w[i] = m.hymn() ? 1 : Math.max(0, b.chars) + PAUSE_END + (afterHeading ? PAUSE_AFTER_HEADING : 0);
            afterHeading = false;
        }
        return w;
    }

    /**
     * Keeps the known points in order. A point at or before an earlier one gives way: this
     * phone's anchor beats home's, and between two of the same kind the earlier block stays.
     */
    private static void dropContradictions(List<Integer> timed, long[] known, boolean[] mine) {
        // home points that contradict a local one
        for (int a : timed) {
            if (!mine[a]) continue;
            for (int b : timed) {
                if (mine[b] || known[b] < 0) continue;
                if ((b < a && known[b] >= known[a]) || (b > a && known[b] <= known[a])) known[b] = -1;
            }
        }
        long last = -1;
        for (int b : timed) {
            if (known[b] < 0) continue;
            if (known[b] <= last) { known[b] = -1; continue; }
            last = known[b];
        }
    }

    private static long clamp(long t, long durationMs) { return t < 0 ? -1 : Math.min(t, durationMs); }

    static TextModel.Source sourceWith(TextModel m, Map<Integer, Long> local) {
        if (local != null && !local.isEmpty()) return TextModel.Source.ANCHORED;   // no longer home's measurement
        return m.source;
    }

    /** The marks over these starts; empty (nothing marked) for null starts. */
    static Marks marks(long[] starts, long durationMs) {
        if (starts == null) return new Marks(new long[0], new int[0], new int[0], new int[0], durationMs);
        List<Integer> timed = new ArrayList<>();
        for (int i = 0; i < starts.length; i++) if (starts[i] >= 0) timed.add(i);
        int[] groupOf = new int[starts.length];
        Arrays.fill(groupOf, -1);
        List<long[]> groups = new ArrayList<>();   // {start, first, mark}
        int open = -1;
        for (int k = 0; k < timed.size(); k++) {
            int b = timed.get(k);
            if (open < 0) open = b;
            boolean last = k == timed.size() - 1;
            long next = last ? durationMs : starts[timed.get(k + 1)];
            if (!last && next - starts[b] < MERGE_MS) continue;    // too short to mark alone: joins the next
            for (int j = k; j >= 0 && timed.get(j) >= open; j--) groupOf[timed.get(j)] = groups.size();
            groups.add(new long[] { starts[open], open, b });
            open = -1;
        }
        long[] gStart = new long[groups.size()];
        int[] gFirst = new int[groups.size()], gMark = new int[groups.size()];
        for (int g = 0; g < gStart.length; g++) {
            gStart[g] = groups.get(g)[0];
            gFirst[g] = (int) groups.get(g)[1];
            gMark[g] = (int) groups.get(g)[2];
        }
        return new Marks(gStart, gFirst, gMark, groupOf, durationMs);
    }

    /** Groups of blocks marked together (a block under {@link #MERGE_MS} rides with the next). */
    static final class Marks {
        private final long[] start;
        private final int[] first, mark, groupOf;
        private final long durationMs;

        private Marks(long[] start, int[] first, int[] mark, int[] groupOf, long durationMs) {
            this.start = start; this.first = first; this.mark = mark; this.groupOf = groupOf; this.durationMs = durationMs;
        }

        /** The marked block (its group's last), or -1 before the first start. Shown {@link #LEAD_MS} early. */
        int indexAt(long positionMs) {
            int g = groupAt(positionMs + LEAD_MS);
            return g < 0 ? -1 : mark[g];
        }

        /** The first block of the group holding this block (the bar covers first..mark); -1 for none. */
        int firstOf(int block) {
            int g = block >= 0 && block < groupOf.length ? groupOf[block] : -1;
            return g < 0 ? -1 : first[g];
        }

        /** 0..1 through the time of the group holding this block. */
        float fractionThrough(int block, long positionMs) {
            int g = block >= 0 && block < groupOf.length ? groupOf[block] : -1;
            if (g < 0) return 0f;
            long s = start[g];
            long e = g + 1 < start.length ? start[g + 1] : durationMs;
            if (positionMs <= s) return 0f;
            if (e <= s || positionMs >= e) return 1f;
            return (float) (positionMs - s) / (float) (e - s);
        }

        private int groupAt(long t) {
            int lo = 0, hi = start.length - 1, found = -1;
            while (lo <= hi) {
                int mid = (lo + hi) >>> 1;
                if (start[mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
            }
            return found;
        }
    }
}
