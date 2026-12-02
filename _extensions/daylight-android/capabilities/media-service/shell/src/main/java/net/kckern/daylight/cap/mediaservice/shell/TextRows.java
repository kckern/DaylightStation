package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A search row of scripture, a conference talk, a hymn or a poem (readalong spec 10.2, 10.3,
 * 10.8): its title, its second line, what a tap plays, where Go to goes, and what search.query
 * counts. Built from the payload's row (Lookup.textFields: textKind, match, block, durationSec,
 * heading, volumeTitle, reference, speaker, conference, session, number, author, chapters,
 * talks, verseText); a row without a textKind keeps its own title and subtitle. Pure.
 */
final class TextRows {
    private TextRows() { }

    /** The status line when Plex failed and the text sources answered (also with no results). */
    static final String PLEX_LATE = "Music and video aren't answering · showing scripture, talks and hymns";

    private static final String DOT = " · ";

    static String textKind(JSONObject row) { return row == null ? "" : row.optString("textKind", ""); }

    static String matchKind(JSONObject row) {
        JSONObject m = row == null ? null : row.optJSONObject("match");
        return m == null ? "" : m.optString("kind", "");
    }

    /** Found by the words in its text (home's phrase or words), not by a name. */
    static boolean byWords(JSONObject row) {
        String k = matchKind(row);
        return "phrase".equals(k) || "words".equals(k);
    }

    private static String verse(JSONObject row) {
        JSONObject m = row.optJSONObject("match");
        if (m == null || m.isNull("verse")) return "";
        Object v = m.opt("verse");
        return v instanceof String || v instanceof Number ? String.valueOf(v) : "";
    }

    private static String snippet(JSONObject row) {
        JSONObject m = row.optJSONObject("match");
        return m == null ? "" : m.optString("snippet", "");
    }

    /** "Alma 32:21" for a verse; every other row its own title. */
    static String title(JSONObject row) {
        String title = row.optString("title", "");
        if (!"verse".equals(MediaKind.normal(row.optString("kind", "")))) return title;
        String v = verse(row);
        String ref = row.optString("reference", "");
        if (ref.isEmpty()) ref = title;
        return v.isEmpty() ? ref : ref + ":" + v;
    }

    /** The row's second line (spec 10.2); a row that is not text, its subtitle. */
    static String line(JSONObject row) {
        if (textKind(row).isEmpty()) return row.optString("subtitle", "");
        String kind = MediaKind.normal(row.optString("kind", ""));
        String quoted = snippet(row).isEmpty() ? "" : "“" + snippet(row) + "”";
        boolean words = byWords(row) && !quoted.isEmpty();
        long seconds = row.optLong("durationSec", 0);
        String length = seconds > 0 ? RowLine.spokenLength(seconds) : "";
        switch (row.optString("kind", "")) {
            case "scripture-book": {
                int n = row.optInt("chapters", 0);
                return join(row.optString("volumeTitle", ""), n > 0 ? n + (n == 1 ? " chapter" : " chapters") : "");
            }
            case "talk-speaker": {
                int n = row.optInt("talks", 0);
                return n > 0 ? n + (n == 1 ? " conference talk" : " conference talks") : "";
            }
            default:
                break;
        }
        switch (kind) {
            case "verse":
                if (words) return snippet(row);
                if (!row.optString("verseText", "").isEmpty()) return row.optString("verseText");
                return chapterLine(row, length);
            case "chapter":
                return words ? snippet(row) : chapterLine(row, length);
            case "lecture": {
                String speaker = row.optString("speaker", "");
                if (words) return join(plainName(speaker), quoted);
                return join(speaker, row.optString("conference", ""), row.optString("session", ""), length);
            }
            case "hymn": {
                int n = row.optInt("number", 0);
                String number = n > 0 ? "Hymn " + n : "";
                return join(number, words ? quoted : length);
            }
            case "poem":
                return join(row.optString("author", ""), words ? quoted : length);
            default:
                return row.optString("subtitle", "");
        }
    }

    private static String chapterLine(JSONObject row, String length) {
        return join(row.optString("volumeTitle", ""), row.optString("heading", ""), length);
    }

    private static String join(String... parts) {
        StringBuilder b = new StringBuilder();
        for (String p : parts) {
            if (p == null || p.isEmpty()) continue;
            if (b.length() > 0) b.append(DOT);
            b.append(p);
        }
        return b.toString();
    }

    private static final Pattern OFFICE = Pattern.compile("^(President|Elder|Sister|Brother|Bishop)\\s+", Pattern.CASE_INSENSITIVE);

    /** A speaker without the title before the name ("Elder Gary E. Stevenson" → "Gary E. Stevenson"). */
    static String plainName(String speaker) {
        return speaker == null ? "" : OFFICE.matcher(speaker.trim()).replaceFirst("");
    }

    /** Who or what Now playing's header names before home answers: a talk's speaker, a poem's author, a chapter's volume, "Hymn 5". */
    static String byline(JSONObject row) {
        switch (textKind(row)) {
            case "talk": return first(row.optString("speaker", ""), row.optString("subtitle", ""));
            case "poem": return first(row.optString("author", ""), row.optString("subtitle", ""));
            case "scripture": return first(row.optString("volumeTitle", ""), row.optString("subtitle", ""));
            case "hymn": return row.optInt("number", 0) > 0 ? "Hymn " + row.optInt("number") : row.optString("subtitle", "");
            default: return row.optString("subtitle", "");
        }
    }

    private static String first(String a, String b) { return a.isEmpty() ? b : a; }

    /**
     * The query's words in {@code line}, as [start, end) pairs in order: whole words, any case,
     * "and" also "&" (as home's search). The activity draws these in full ink and the rest muted.
     */
    static int[] highlights(String line, String query) {
        if (line == null || line.isEmpty() || query == null) return new int[0];
        List<int[]> hits = new ArrayList<>();
        for (String w : query.toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}&']+")) {
            if (w.isEmpty()) continue;
            String pattern = "and".equals(w) || "&".equals(w) ? "(?:and|&)" : Pattern.quote(w);
            Matcher m = Pattern.compile("(?<![\\p{L}\\p{N}])" + pattern + "(?![\\p{L}\\p{N}])",
                    Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE).matcher(line);
            while (m.find()) hits.add(new int[] { m.start(), m.end() });
        }
        hits.sort((a, b) -> a[0] != b[0] ? Integer.compare(a[0], b[0]) : Integer.compare(b[1], a[1]));
        List<int[]> merged = new ArrayList<>();
        for (int[] h : hits) {
            int[] last = merged.isEmpty() ? null : merged.get(merged.size() - 1);
            if (last != null && h[0] <= last[1]) last[1] = Math.max(last[1], h[1]);
            else merged.add(new int[] { h[0], h[1] });
        }
        int[] out = new int[merged.size() * 2];
        for (int i = 0; i < merged.size(); i++) { out[2 * i] = merged.get(i)[0]; out[2 * i + 1] = merged.get(i)[1]; }
        return out;
    }

    /**
     * The block Now playing opens and plays from (Starting.EXTRA_BLOCK): a verse's, or a talk's
     * paragraph found by its words; -1 for anything else (a chapter, a talk by name, a hymn or a
     * poem play from home's place or the start).
     */
    static int startBlock(JSONObject row) {
        int block = row.optInt("block", -1);
        if (block < 0) return -1;
        String kind = MediaKind.normal(row.optString("kind", ""));
        if ("verse".equals(kind)) return block;
        if ("lecture".equals(kind) && "talk".equals(textKind(row)) && byWords(row)) return block;
        return -1;
    }

    private static final Pattern TALK = Pattern.compile("^talk:([A-Za-z0-9_-]+)/([a-z]+\\d{6})/[^/]+$");
    private static final Pattern POEM = Pattern.compile("^readalong:poetry/([^/]+)/[^/]+$");
    private static final Pattern SCRIPTURE = Pattern.compile("^readalong:scripture/([a-z]+)/[^/]+/\\d+$");

    /**
     * The collection a talk or a poem is queued in, by home's own rule (TextCollectionAdapter.containerOf):
     * {@code text:talk/<series>/<conf>}, {@code text:poem/<coll>}. "" for anything else: a scripture
     * chapter's book is not in its id ({@link #bookIn}), a hymn plays alone.
     */
    static String container(String contentId) {
        String id = TextIds.canonical(contentId);
        Matcher t = TALK.matcher(id);
        if (t.matches()) return "text:talk/" + t.group(1) + "/" + t.group(2);
        Matcher p = POEM.matcher(id);
        if (p.matches()) return "text:poem/" + p.group(1);
        return "";
    }

    /** A scripture chapter's volume ("bom"), or "". */
    static String volume(String contentId) {
        Matcher m = SCRIPTURE.matcher(TextIds.canonical(contentId));
        return m.matches() ? m.group(1) : "";
    }

    private static final Pattern CHAPTER_NUMBER = Pattern.compile("\\s+\\d+(:\\d+)?$");

    /**
     * A chapter's book name: its reference without the chapter ("Alma 32" → "Alma"). Home titles a
     * book and a chapter from the same reference library, so this is the book's title on its volume.
     */
    static String bookName(JSONObject row) {
        String ref = row.optString("reference", "");
        if (ref.isEmpty()) ref = row.optString("title", "");
        return CHAPTER_NUMBER.matcher(ref.trim()).replaceFirst("");
    }

    /** The book called {@code name} on a volume's level (home's text browse answer), its text: id; "" when none. */
    static String bookIn(JSONObject level, String name) {
        JSONArray items = level == null ? null : level.optJSONArray("items");
        if (items == null || name == null || name.isEmpty()) return "";
        for (int i = 0; i < items.length(); i++) {
            JSONObject b = items.optJSONObject(i);
            if (b != null && name.equalsIgnoreCase(b.optString("title", "").trim())) return b.optString("id", "");
        }
        return "";
    }

    /**
     * The list home says the row plays in (its listId, a {@code text:} id), "" for a hymn (it
     * plays alone), or null when home did not say (an older home: the caller works it out).
     */
    static String listOf(JSONObject row) {
        if ("hymn".equals(textKind(row))) return "";
        String told = row.optString("listId", "");
        return told.startsWith("text:") ? told : null;
    }

    /** What a tap plays: the item, with its list after it ({@code p:<id>|<list>}); a hymn alone. */
    static String tapId(JSONObject row, String listId) {
        String id = row.optString("contentId", "");
        boolean alone = "hymn".equals(textKind(row)) || listId == null || listId.isEmpty();
        return "p:" + id + (alone ? "" : "|" + listId);
    }

    /** "Go to Alma", "Go to October 2025": the row's book or conference. */
    static String goToWords(JSONObject row) {
        switch (textKind(row)) {
            case "scripture": return "Go to " + bookName(row);
            case "talk": return row.optString("conference", "").isEmpty() ? "Go to the conference" : "Go to " + row.optString("conference");
            default: return "Go to album";
        }
    }

    /** Keep on one text item (spec 12): "Keep this chapter", "Keep this talk", "Keep this hymn", "Keep this poem". */
    static String keepOneWords(String textKind) {
        switch (textKind == null ? "" : textKind) {
            case "scripture": return "Keep this chapter";
            case "talk": return "Keep this talk";
            case "hymn": return "Keep this hymn";
            case "poem": return "Keep this poem";
            default: return "Keep this track";
        }
    }

    /** Keep on the whole it is in: "Keep Alma", "Keep October 2025"; "Keep the collection" with no name. */
    static String keepWholeWords(String name) {
        return name == null || name.trim().isEmpty() ? "Keep the collection" : "Keep " + name.trim();
    }

    /**
     * The glyph word (CoverGlyph.of) a text search row shows before or without its cover: an open
     * book for scripture and poems, the hymnal for a hymn, a conference talk's book (lecture), a
     * person for a speaker; null for a row that is not text (the caller's own rule).
     */
    static String glyph(JSONObject row) {
        if (textKind(row).isEmpty()) return null;
        switch (row.optString("kind", "")) {
            case "hymn": return "hymn";
            case "talk-speaker": return "talk-speaker";
            case "lecture": return "lecture";
            default: return "book";
        }
    }

    /** A verse's Play from the start plays its chapter. */
    static String playFromStartWords(String rowKind) {
        return "verse".equals(MediaKind.normal(rowKind)) ? "Play the chapter from the start" : "Play from the start";
    }

    /** What search.query counts (spec 10.8): never the query or a title. */
    static final class Counts {
        int rows, text, textMatches;
        boolean reference;
    }

    static Counts counts(JSONObject answer) {
        Counts c = new Counts();
        if (answer == null) return c;
        JSONObject ref = answer.optJSONObject("reference");
        if (ref != null) { c.reference = true; tally(c, ref); }
        JSONArray groups = answer.optJSONArray("groups");
        for (int g = 0; groups != null && g < groups.length(); g++) {
            JSONObject grp = groups.optJSONObject(g);
            JSONArray items = grp == null ? null : grp.optJSONArray("items");
            for (int i = 0; items != null && i < items.length(); i++) tally(c, items.optJSONObject(i));
        }
        return c;
    }

    private static void tally(Counts c, JSONObject row) {
        if (row == null) return;
        c.rows++;
        if (textKind(row).isEmpty()) return;
        c.text++;
        if (byWords(row)) c.textMatches++;
    }
}
