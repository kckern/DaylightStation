package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public class TextTimingTest {
    private static TextModel model(String kind, String blocks, String timing) throws Exception {
        return TextModel.parse(new JSONObject("{\"id\":\"x:1\",\"kind\":\"" + kind + "\",\"title\":\"T\",\"rev\":\"r\",\"timing\":" + timing + ",\"blocks\":[" + blocks + "]}"));
    }
    private static String v(String n, int chars) { return "{\"t\":\"verse\",\"n\":\"" + n + "\",\"chars\":" + chars + ",\"lines\":[{\"text\":\"x\"}]}"; }

    @Test public void estimatedSplitsTheSpanByCharactersPlusPauses() throws Exception {
        // shares: (88+12), (188+12) -> 100 : 200 of a 30 s span
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 188), "{\"source\":\"estimated\",\"leadInMs\":0,\"tailMs\":0}");
        long[] s = TextTiming.starts(m, 30_000, null);
        assertEquals(0, s[0]);
        assertEquals(10_000, s[1]);
    }

    @Test public void leadInAndTailBoundTheSpanAndAHeadingAddsAPause() throws Exception {
        TextModel m = model("scripture", "{\"t\":\"heading\",\"text\":\"H\"}," + v("1", 58) + "," + v("2", 88),
                "{\"source\":\"estimated\",\"leadInMs\":2000,\"tailMs\":1000}");
        long[] s = TextTiming.starts(m, 23_000, null);
        assertEquals(-1, s[0]);                 // headings are never timed
        assertEquals(2_000, s[1]);              // shares (58+12+30)=100 : (88+12)=100 of 20 s
        assertEquals(12_000, s[2]);
    }

    @Test public void aNoteBetweenAHeadingAndItsBlockKeepsTheHeadingPause() throws Exception {
        TextModel m = model("scripture", v("1", 88) + ",{\"t\":\"heading\",\"text\":\"H\"},{\"t\":\"note\",\"role\":\"headnote\",\"text\":\"n\"}," + v("2", 58) + "," + v("3", 88),
                "{\"source\":\"estimated\"}");
        long[] s = TextTiming.starts(m, 30_000, null);   // 100 : 100 : 100
        assertEquals(-1, s[2]);
        assertEquals(10_000, s[3]);
        assertEquals(20_000, s[4]);
    }

    @Test public void aLeadInAndTailThatFillTheDurationAreIgnored() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88) + "," + v("3", 188),
                "{\"source\":\"estimated\",\"leadInMs\":5000,\"tailMs\":6000}");
        long[] s = TextTiming.starts(m, 8_000, null);   // 100 : 100 : 200 of [0, 8000]
        assertEquals(0, s[0]);
        assertEquals(2_000, s[1]);
        assertEquals(4_000, s[2]);
    }

    @Test public void hymnStanzasShareEqually() throws Exception {
        String st = "{\"t\":\"stanza\",\"n\":1,\"chars\":10,\"lines\":[{\"text\":\"a\"}]},{\"t\":\"stanza\",\"n\":2,\"chars\":90,\"lines\":[{\"text\":\"b\"}]}";
        long[] s = TextTiming.starts(model("hymn", st, "{\"source\":\"estimated\"}"), 200_000, null);
        assertEquals(100_000, s[1]);
    }

    @Test public void anchorsPinTheirBlocksAndTheEstimateFillsBetween() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88) + "," + v("3", 88) + "," + v("4", 88),
                "{\"source\":\"anchored\",\"leadInMs\":0,\"tailMs\":0,\"starts\":[null,null,20000,null]}");
        long[] s = TextTiming.starts(m, 40_000, null);
        assertEquals(0, s[0]);
        assertEquals(10_000, s[1]);
        assertEquals(20_000, s[2]);
        assertEquals(30_000, s[3]);
    }

    @Test public void aLocalAnchorOverridesHomes() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88), "{\"source\":\"estimated\"}");
        java.util.Map<Integer, Long> local = new java.util.HashMap<>();
        local.put(1, 25_000L);
        assertEquals(25_000, TextTiming.starts(m, 40_000, local)[1]);
        assertEquals(TextModel.Source.ANCHORED, TextTiming.sourceWith(m, local));
    }

    @Test public void aLocalAnchorDropsHomeAnchorsItContradicts() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88) + "," + v("3", 88) + "," + v("4", 88),
                "{\"source\":\"anchored\",\"starts\":[null,30000,null,null]}");
        java.util.Map<Integer, Long> local = new java.util.HashMap<>();
        local.put(2, 20_000L);                  // block 3 read before home's block 2: home's point gives way
        local.put(9, 1_000L);                   // not a block: ignored
        long[] s = TextTiming.starts(m, 40_000, local);
        assertEquals(10_000, s[1]);
        assertEquals(20_000, s[2]);
        assertMonotonic(s, 40_000);
    }

    @Test public void measuredStartsAreUsedAsGiven() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 1) + "," + v("3", 88),
                "{\"source\":\"measured\",\"starts\":[1000,7000,null]}");
        long[] s = TextTiming.starts(m, 31_000, null);
        assertEquals(1_000, s[0]);
        assertEquals(7_000, s[1]);
        assertTrue(s[2] > 7_000);               // unknown entries estimated as anchored
        assertEquals(TextModel.Source.MEASURED, TextTiming.sourceWith(m, null));
        java.util.Map<Integer, Long> local = new java.util.HashMap<>();
        local.put(2, 20_000L);
        assertEquals(TextModel.Source.ANCHORED, TextTiming.sourceWith(m, local));   // no longer home's measurement
    }

    @Test public void outOfOrderMeasuredStartsAreReEstimatedInOrder() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88) + "," + v("3", 88),
                "{\"source\":\"measured\",\"starts\":[0,25000,20000]}");
        long[] s = TextTiming.starts(m, 40_000, null);
        assertEquals(0, s[0]);
        assertEquals(25_000, s[1]);
        assertEquals(32_500, s[2]);             // 20000 went back: dropped, block 3 estimated after block 2
        assertMonotonic(s, 40_000);
    }

    @Test public void aSpanWithNoRoomKeepsTheOrder() throws Exception {
        TextModel m = model("scripture", v("1", 88) + "," + v("2", 88) + "," + v("3", 88),
                "{\"source\":\"anchored\",\"leadInMs\":5000,\"tailMs\":0,\"starts\":[null,3000,null]}");
        long[] s = TextTiming.starts(m, 10_000, null);
        assertEquals(3_000, s[0]);              // lead-in past the first anchor: the block before it starts with it
        assertEquals(3_000, s[1]);
        assertMonotonic(s, 10_000);
        assertEquals(TextModel.Source.ESTIMATED, TextTiming.sourceWith(model("scripture", v("1", 1), "{\"source\":\"estimated\"}"), null));
    }

    @Test public void markFollowsWithALeadAndMergesShortBlocks() throws Exception {
        long[] starts = { -1, 0, 10_000, 10_800, 20_000 };   // block 2 lasts 0.8 s: marked with block 3
        TextTiming.Marks marks = TextTiming.marks(starts, 30_000);
        assertEquals(-1, marks.indexAt(-500));
        assertEquals(1, marks.indexAt(0));
        assertEquals(1, marks.indexAt(9_700));
        assertEquals(3, marks.indexAt(9_800));          // 250 ms lead, and the short block's start is its group's
        assertEquals(2, marks.firstOf(3));               // the bar covers blocks 2 and 3
        assertEquals(4, marks.indexAt(60_000));          // after the end the last stays marked
        assertEquals(0.5f, marks.fractionThrough(4, 25_000), 0.001f);
    }

    @Test public void aZeroDurationGivesNoStarts() throws Exception {
        TextModel m = model("scripture", v("1", 88), "{\"source\":\"estimated\"}");
        assertNull(TextTiming.starts(m, 0, null));
        assertEquals(-1, TextTiming.marks(null, 1000).indexAt(500));
    }

    /** Alma 32 as home serves it (sebom: a section note, three headings, 43 verses; chars from home's own count), ~635 s. */
    static final String[] ALMA_32 = { "N:section", "H", "1:163", "2:164", "3:221", "4:193", "5:362", "6:182", "H", "7:132", "8:47", "9:92",
            "10:78", "11:69", "12:291", "13:210", "14:145", "15:171", "16:247", "17:100", "18:96", "19:137", "20:124", "H", "21:133", "22:164",
            "23:159", "24:175", "25:170", "26:156", "27:226", "28:436", "29:99", "30:285", "31:97", "32:86", "33:135", "34:258", "35:187", "36:144",
            "37:201", "38:179", "39:182", "40:119", "41:204", "42:334", "43:130" };

    private static TextModel alma(String timing) throws Exception {
        StringBuilder b = new StringBuilder();
        for (String s : ALMA_32) {
            if (b.length() > 0) b.append(',');
            if (s.equals("H")) b.append("{\"t\":\"heading\",\"text\":\"H\"}");
            else if (s.startsWith("N:")) b.append("{\"t\":\"note\",\"role\":\"section\",\"text\":\"n\"}");
            else { String[] p = s.split(":"); b.append(v(p[0], Integer.parseInt(p[1]))); }
        }
        return model("scripture", b.toString(), timing);
    }

    @Test public void aRealChapterGivesOrderedStartsInsideTheSpan() throws Exception {
        TextModel m = alma("{\"source\":\"estimated\",\"leadInMs\":4000,\"tailMs\":2500}");
        long duration = 635_000;
        long[] s = TextTiming.starts(m, duration, null);
        assertEquals(ALMA_32.length, s.length);
        int timed = 0;
        for (int i = 0; i < s.length; i++) {
            if (m.blocks.get(i).timed()) { timed++; assertTrue(s[i] >= 4_000 && s[i] < duration - 2_500); }
            else assertEquals(-1, s[i]);
        }
        assertEquals(43, timed);
        assertEquals(4_000, s[2]);              // verse 1 opens the span
        assertMonotonic(s, duration);
        TextTiming.Marks marks = TextTiming.marks(s, duration);
        int last = -1;
        for (long t = 0; t <= duration; t += 100) {
            int mark = marks.indexAt(t);
            assertTrue(mark >= last);           // the mark never goes back
            last = mark;
        }
        assertEquals(ALMA_32.length - 1, last);

        // an anchor at verse 21 (block 24) halfway through: everything stays ordered
        java.util.Map<Integer, Long> local = new java.util.HashMap<>();
        local.put(24, 300_000L);
        long[] a = TextTiming.starts(m, duration, local);
        assertEquals(300_000, a[24]);
        assertMonotonic(a, duration);
    }

    /** indexAt is a binary search: 200 000 lookups over 200 000 blocks would take minutes if it scanned. */
    @Test(timeout = 3_000) public void indexAtIsLogarithmic() {
        int n = 200_000;
        long[] starts = new long[n];
        for (int i = 0; i < n; i++) starts[i] = i * 2_000L;
        long duration = n * 2_000L;
        TextTiming.Marks marks = TextTiming.marks(starts, duration);
        long sum = 0;
        for (int i = 0; i < n; i++) sum += marks.indexAt(duration - 1 - i * 1_000L);
        assertTrue(sum > 0);
        assertEquals(n - 1, marks.indexAt(duration));
    }

    private static void assertMonotonic(long[] s, long duration) {
        long prev = -1;
        for (long x : s) {
            if (x < 0) continue;
            assertTrue("starts go back: " + x + " after " + prev, x >= prev);
            assertTrue(x <= duration);
            prev = x;
        }
    }
}
