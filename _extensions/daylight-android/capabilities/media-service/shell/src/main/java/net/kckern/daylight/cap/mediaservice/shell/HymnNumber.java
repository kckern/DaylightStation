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
