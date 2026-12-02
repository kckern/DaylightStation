package net.kckern.daylight.cap.mediaservice;

import org.json.JSONArray;
import org.json.JSONObject;

/** Small text answers in the shape home's text route sends (readalong spec 4.2), for the JVM tests. */
final class TextFixtures {
    private TextFixtures() { }

    static final String VERSE_21 = "And now as I said concerning faith—faith is not to have a perfect knowledge of things; "
            + "therefore if ye have faith ye hope for things which are not seen, which are true.";

    /** Alma 32 cut to blocks 0 to 4: a heading, a summary, verses 1, 20 and 21 (verse 21 is block 4). */
    static JSONObject alma32() {
        try {
            return new JSONObject().put("id", "readalong:scripture/bom/sebom/34541").put("kind", "scripture")
                    .put("title", "Alma 32").put("byline", "Book of Mormon")
                    .put("context", new JSONObject().put("volume", "bom").put("book", "Alma").put("chapter", 32))
                    .put("blocks", new JSONArray()
                            .put(new JSONObject().put("t", "heading").put("text", "Chapter 32"))
                            .put(new JSONObject().put("t", "note").put("role", "summary").put("text", "Alma teaches the poor concerning faith."))
                            .put(verse("1", "And it came to pass that they did go forth, and began to preach the word of God unto the people,"))
                            .put(verse("20", "And now, how much more cursed is he that knoweth the will of God and doeth it not, than he that only believeth,"))
                            .put(verse("21", VERSE_21)))
                    .put("timing", new JSONObject().put("source", "estimated").put("leadInMs", 0).put("tailMs", 0))
                    .put("rev", "r1");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** A talk of three paragraphs: "faith and hope" as a phrase in the third, "hope … faith" scattered in the second. */
    static JSONObject talk() {
        try {
            return new JSONObject().put("id", "talk:a/b/12").put("kind", "talk")
                    .put("title", "Blessed Are the Peacemakers").put("byline", "Elder Gary E. Stevenson")
                    .put("context", new JSONObject().put("conference", "October 2025"))
                    .put("blocks", new JSONArray()
                            .put(para("Brothers and sisters, peace be with you."))
                            .put(para("We hope that your faith grows."))
                            .put(para("Peacemaking needs faith and hope in Christ.")))
                    .put("rev", "r2");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static JSONObject verse(String n, String text) throws Exception {
        return new JSONObject().put("t", "verse").put("n", n)
                .put("lines", new JSONArray().put(new JSONObject().put("text", text))).put("chars", text.length());
    }

    private static JSONObject para(String text) throws Exception {
        return new JSONObject().put("t", "para").put("lines", new JSONArray().put(new JSONObject().put("text", text))).put("chars", text.length());
    }
}
