package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

import java.util.List;

/**
 * The Hymns page's Hymn number field (readalong spec 8.2, 12): what is typed, as the row it
 * scrolls to. Pure.
 */
final class HymnNumber {
    private HymnNumber() { }

    /** The hymns page of the text library. */
    static final String PAGE = "c:text:hymn";

    /** {@link #find}: the hymn is on a page not loaded yet; load the next one and look again. */
    static final int LOAD_MORE = -2;

    /**
     * Where the typed hymn is on a page loaded a page at a time (hymns come in number order):
     * its row's index; {@link #LOAD_MORE} while it can only be on a later page (the rows end in
     * a More row and every hymn loaded is numbered lower); -1 when there is none.
     */
    static int find(List<JSONObject> rows, String typed) { return find(rows, typed, false); }

    /**
     * {@link #find} while a page may be on its way ({@code pageLoading}: its More row is gone
     * from the rows until it lands): a hymn above every one loaded is still {@link #LOAD_MORE},
     * so the number is kept and looked for again when the page comes.
     */
    static int find(List<JSONObject> rows, String typed, boolean pageLoading) {
        int at = indexOf(rows, typed);
        if (at >= 0) return at;
        int n;
        try { n = Integer.parseInt(typed == null ? "" : typed.trim()); } catch (NumberFormatException notANumber) { return -1; }
        boolean more = pageLoading || (!rows.isEmpty() && rows.get(rows.size() - 1).optString("id").startsWith("m:"));
        if (n <= 0 || rows.isEmpty() || !more) return -1;
        int highest = 0;
        for (JSONObject r : rows) highest = Math.max(highest, r.optInt("number", 0));
        return n > highest ? LOAD_MORE : -1;
    }

    /** The index of the first row whose hymn number is {@code typed}, or -1 (nothing typed, not a number, no such hymn). */
    static int indexOf(List<JSONObject> rows, String typed) {
        String t = typed == null ? "" : typed.trim();
        if (t.isEmpty() || t.length() > 5) return -1;
        int n;
        try { n = Integer.parseInt(t); } catch (NumberFormatException notANumber) { return -1; }
        if (n <= 0) return -1;
        for (int i = 0; i < rows.size(); i++) if (rows.get(i).optInt("number", 0) == n) return i;
        return -1;
    }
}
