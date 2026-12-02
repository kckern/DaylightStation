package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

import java.util.List;

/**
 * A scripture book's page in the library (readalong spec 8.2): its chapters as a grid of
 * numbered cells, not a list of 63 "Chapter N" rows. A cell is filled once its chapter is
 * heard (home's progress 0.9 or more, its finished line), ringed while in progress, plain
 * otherwise. The header line counts the chapters and their time. Pure.
 */
final class ChapterGrid {
    private ChapterGrid() { }

    /** A cell's side, and the smallest column the grid lays out. */
    static final int CELL_DP = 56;

    /** Home's line for a heard item (backend-contract: progress 0.9 or more is finished). */
    static final double FINISHED_AT = 0.9;

    enum State { NONE, STARTED, FINISHED }

    /** A cell by its chapter's progress (0..1 heard): finished at 0.9, started above 0, else none. */
    static State cellState(double progress) {
        if (Double.isNaN(progress) || progress <= 0) return State.NONE;
        return progress >= FINISHED_AT ? State.FINISHED : State.STARTED;
    }

    /** Whether a page is a scripture book of the text library (a grid page, not a book of parts). */
    static boolean isTextBook(String parent, String kind) {
        return "book".equals(MediaKind.normal(kind)) && parent != null && parent.startsWith("c:text:scripture/");
    }

    /** A cell's number: home's chapter number, else its place in the book. */
    static int number(JSONObject row, int index) {
        int chapter = row == null ? 0 : row.optInt("chapter", 0);
        return chapter > 0 ? chapter : index + 1;
    }

    /** Whether any chapter is begun (the primary is Resume rather than Play). */
    static boolean started(List<JSONObject> rows) {
        for (JSONObject r : rows) if (r.optString("id").startsWith("p:") && cellState(r.optDouble("progress", 0)) != State.NONE) return true;
        return false;
    }

    /** "22 chapters · 3 h 10 min" from the loaded chapters ("22 chapters" while no length is known). */
    static String headerLine(List<JSONObject> rows) {
        int n = 0;
        long total = 0;
        for (JSONObject r : rows) {
            if (!r.optString("id").startsWith("p:")) continue;
            n++;
            total += Math.max(0, r.optLong("durationSec", 0));
        }
        if (n == 0) return "";
        String count = n + RowLine.NB + (n == 1 ? "chapter" : "chapters");
        return total > 0 ? count + " · " + RowLine.spokenLength(total) : count;
    }

    /**
     * The header line from the payload's summary of the whole book ({total, totalDurationSec},
     * readalong spec 8.2), so a book shown a page at a time says all of it; the loaded rows
     * while there is no summary (a page drawn from the phone's last answer).
     */
    static String headerLine(JSONObject level, List<JSONObject> rows) {
        int n = level == null ? 0 : level.optInt("total", 0);
        if (n <= 0) return headerLine(rows);
        long total = Math.max(0, level.optLong("totalDurationSec", 0));
        String count = n + RowLine.NB + (n == 1 ? "chapter" : "chapters");
        return total > 0 ? count + " · " + RowLine.spokenLength(total) : count;
    }

    /** Resume rather than Play: the summary's word for the whole book, else the loaded rows'. */
    static boolean started(JSONObject level, List<JSONObject> rows) {
        return level != null && level.has("started") ? level.optBoolean("started") : started(rows);
    }

    /** What Resume plays: the summary's chapter (p:&lt;chapter&gt;|&lt;book&gt;: from it, the rest of the book after), else the book. */
    static String resumeTarget(JSONObject level, String book) {
        String id = level == null ? "" : level.optString("resumeId", "");
        return id.startsWith("p:") ? id : book;
    }

    /** What TalkBack reads for a cell: "Chapter 32, finished". */
    static String spoken(int number, State state) {
        return "Chapter " + number + (state == State.FINISHED ? ", finished" : state == State.STARTED ? ", in progress" : "");
    }
}
