package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * One text as home's text route answers it (spec 4.2): blocks in reading order, the timing
 * home knows, and the names a block goes by on the phone. Pure (org.json only).
 *
 * Every block home sends is kept, in order, so a block's index here is its index in home's
 * {@code timing.starts} and in an anchor. A block kind the phone does not know is kept as a
 * plain note; a note role it does not know is kept as given (the view draws it as a plain note).
 */
final class TextModel {
    enum Source { MEASURED, ANCHORED, ESTIMATED }

    final String id, kind, title, byline, rev;
    final Source source;
    final long leadInMs, tailMs;
    /** Home's start per block (-1 unknown), or null when home sent none. */
    final long[] homeStarts;
    final List<Block> blocks;
    final JSONObject context;
    /** The answer as received, for kept copies. */
    final JSONObject raw;
    /** Per block: its 1-based number among the talk's paragraphs, 0 for others. */
    private final int[] paraOrdinal;

    static final class Line {
        final String text;
        final boolean indent;
        /** Home's {@code break} ("para", …) or null. */
        final String brk;

        Line(String text, boolean indent, String brk) { this.text = text; this.indent = indent; this.brk = brk; }
    }

    static final class Block {
        /** heading | note | verse | para | stanza */
        final String type;
        /** verse and stanza number as home sent it, else "". */
        final String n;
        /** A note's role (summary, background, headnote, section, subtitle, or one the phone does not know), else "". */
        final String role;
        final List<Line> lines;
        /** A heading's or note's words. */
        final String text;
        /** Letters and digits (home's count when it sent one). */
        final int chars;

        Block(String type, String n, String role, List<Line> lines, String text, int chars) {
            this.type = type; this.n = n; this.role = role; this.lines = lines; this.text = text; this.chars = chars;
        }

        boolean timed() { return "verse".equals(type) || "para".equals(type) || "stanza".equals(type); }
        boolean heading() { return "heading".equals(type); }
        boolean note() { return "note".equals(type); }
    }

    private TextModel(JSONObject raw, List<Block> blocks) {
        this.raw = raw;
        this.blocks = Collections.unmodifiableList(blocks);
        id = raw.optString("id", "");
        kind = raw.optString("kind", "").toLowerCase(Locale.ROOT);
        title = raw.optString("title", "");
        byline = raw.optString("byline", "");
        rev = raw.optString("rev", "");
        JSONObject c = raw.optJSONObject("context");
        context = c != null ? c : new JSONObject();
        JSONObject timing = raw.optJSONObject("timing");
        if (timing == null) timing = new JSONObject();
        String s = timing.optString("source", "");
        source = "measured".equals(s) ? Source.MEASURED : "anchored".equals(s) ? Source.ANCHORED : Source.ESTIMATED;
        leadInMs = Math.max(0, timing.optLong("leadInMs", 0));
        tailMs = Math.max(0, timing.optLong("tailMs", 0));
        homeStarts = starts(timing.optJSONArray("starts"), blocks.size());
        paraOrdinal = new int[blocks.size()];
        int paras = 0;
        for (int i = 0; i < paraOrdinal.length; i++) if ("para".equals(blocks.get(i).type)) paraOrdinal[i] = ++paras;
    }

    /** The text, or null when the answer has no blocks (no text to show). */
    static TextModel parse(JSONObject answer) {
        if (answer == null) return null;
        JSONArray a = answer.optJSONArray("blocks");
        if (a == null || a.length() == 0) return null;
        List<Block> blocks = new ArrayList<>(a.length());
        for (int i = 0; i < a.length(); i++) blocks.add(block(a.optJSONObject(i)));
        return new TextModel(answer, blocks);
    }

    /**
     * The same text with home's newer {@code timing} (an anchor's answer): same blocks, same rev.
     * This one when there is no timing or it cannot be read.
     */
    TextModel withTiming(JSONObject timing) {
        if (timing == null) return this;
        try {
            TextModel next = parse(new JSONObject(raw.toString()).put("timing", timing));
            return next == null ? this : next;
        } catch (Exception unreadable) {
            return this;
        }
    }

    private static Block block(JSONObject b) {
        if (b == null) return new Block("note", "", "", Collections.emptyList(), "", 0);
        String t = b.optString("t", "");
        List<Line> lines = lines(b.optJSONArray("lines"));
        String text = b.optString("text", "");
        boolean known = "heading".equals(t) || "note".equals(t) || "verse".equals(t) || "para".equals(t) || "stanza".equals(t);
        if (!known) {
            // never dropped: indexes must stay home's
            if (text.isEmpty()) text = joined(lines);
            return new Block("note", "", "", Collections.emptyList(), text, 0);
        }
        int chars = b.has("chars") && b.optInt("chars", -1) >= 0 ? b.optInt("chars") : countLines(lines, text);
        return new Block(t, b.optString("n", ""), b.optString("role", ""), lines, text, chars);
    }

    private static List<Line> lines(JSONArray a) {
        if (a == null) return Collections.emptyList();
        List<Line> out = new ArrayList<>(a.length());
        for (int i = 0; i < a.length(); i++) {
            JSONObject l = a.optJSONObject(i);
            if (l == null) continue;
            String brk = l.isNull("break") ? null : l.optString("break", null);
            out.add(new Line(l.optString("text", ""), l.optBoolean("indent", false), brk == null || brk.isEmpty() ? null : brk));
        }
        return Collections.unmodifiableList(out);
    }

    private static long[] starts(JSONArray a, int size) {
        if (a == null) return null;
        long[] out = new long[size];
        for (int i = 0; i < size; i++) {
            double d = i < a.length() && !a.isNull(i) ? a.optDouble(i, Double.NaN) : Double.NaN;
            out[i] = Double.isNaN(d) || d < 0 ? -1 : Math.round(d);
        }
        return out;
    }

    private static String joined(List<Line> lines) {
        StringBuilder out = new StringBuilder();
        for (Line l : lines) {
            if (out.length() > 0) out.append('\n');
            out.append(l.text);
        }
        return out.toString();
    }

    private static int countLines(List<Line> lines, String text) {
        if (lines.isEmpty()) return countChars(text);
        int n = 0;
        for (Line l : lines) n += countChars(l.text);
        return n;
    }

    /**
     * Letters and digits, as home's {@code countChars} ({@code [\p{L}\p{N}]}, by code point). Only a
     * fallback: home's own {@code chars} is preferred, because the Unicode tables here are the
     * device's ICU/JDK version and can differ from home's on newly assigned characters.
     */
    static int countChars(String s) {
        if (s == null) return 0;
        int n = 0;
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            switch (Character.getType(cp)) {
                case Character.UPPERCASE_LETTER: case Character.LOWERCASE_LETTER: case Character.TITLECASE_LETTER:
                case Character.MODIFIER_LETTER: case Character.OTHER_LETTER:
                case Character.DECIMAL_DIGIT_NUMBER: case Character.LETTER_NUMBER: case Character.OTHER_NUMBER:
                    n++;
                    break;
                default:
                    break;
            }
            i += Character.charCount(cp);
        }
        return n;
    }

    boolean hymn() { return "hymn".equals(kind); }

    /** "verse 21", "paragraph 2", "stanza 2"; null for headings and notes. */
    String blockName(int i) {
        Block b = at(i);
        if (b == null) return null;
        switch (b.type) {
            case "verse": return b.n.isEmpty() ? "verse" : "verse " + b.n;
            case "stanza": return b.n.isEmpty() ? "stanza" : "stanza " + b.n;
            case "para": return "paragraph " + paraOrdinal[i];
            default: return null;
        }
    }

    /** The block's sheet title: "Alma 32:21" for a verse, else the capitalised block name ("Paragraph 2"). */
    String sheetTitle(int i) {
        Block b = at(i);
        if (b == null) return null;
        if ("scripture".equals(kind) && "verse".equals(b.type)) {
            String book = context.optString("book", ""), chapter = context.optString("chapter", "");
            if (!book.isEmpty() && !chapter.isEmpty()) return book + " " + chapter + ":" + b.n;
            return title + ":" + b.n;
        }
        String name = blockName(i);
        if (name == null) return null;
        return Character.toUpperCase(name.charAt(0)) + name.substring(1);
    }

    /** The block's words and where they are from: "And now…\n— Alma 32:21". */
    String copyText(int i) {
        Block b = at(i);
        if (b == null) return null;
        String words = b.lines.isEmpty() ? b.text : joined(b.lines);
        String ref;
        if ("scripture".equals(kind) && "verse".equals(b.type)) ref = sheetTitle(i);
        else if ("talk".equals(kind) && !byline.isEmpty()) ref = title + ", " + byline;
        else ref = title;
        return ref == null || ref.isEmpty() ? words : words + "\n— " + ref;
    }

    private Block at(int i) { return i >= 0 && i < blocks.size() ? blocks.get(i) : null; }
}
