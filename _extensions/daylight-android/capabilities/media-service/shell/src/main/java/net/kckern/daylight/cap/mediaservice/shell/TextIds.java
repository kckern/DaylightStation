package net.kckern.daylight.cap.mediaservice.shell;

/**
 * A text item's canonical id and its kind, by home's own rule ({@code canonicalTextId} and
 * {@code textKindOf} in {@code __capabilities/content-catalog/server/domain/text/textIds.mjs},
 * plan decision P1). Pure.
 *
 * <p>Used only where home did not say: a screen's session snapshot carries the item's id and
 * format but no {@code textKind}, so a screen target reads the kind from the id. Everything home
 * answers itself (queues, play, search) carries {@code textKind} and is read, never inferred.
 */
final class TextIds {
    private TextIds() { }

    /** {@code <conference>/<n>}: a conference folder (letters + YYYYMM) and a talk, no series. */
    private static final java.util.regex.Pattern SHORT_TALK = java.util.regex.Pattern.compile("^([a-z]+)\\d{6}/[^/]+$");
    private static final java.util.regex.Pattern DIGITS = java.util.regex.Pattern.compile("^\\d+$");

    /**
     * The canonical id: scripture {@code readalong:scripture/...}, talk {@code talk:<series>/<conf>/<n>},
     * poem {@code readalong:poetry/...}, hymn {@code singalong:hymn/<n>}. Legacy forms map onto these;
     * anything else comes back unchanged ("" for null).
     */
    static String canonical(String id) {
        String s = id == null ? "" : id;
        int colon = s.indexOf(':');
        if (colon < 0) return s;
        String src = s.substring(0, colon), local = s.substring(colon + 1);
        if ("readalong".equals(src) && local.startsWith("talks/")) return canonical("talk:" + local.substring("talks/".length()));
        if ("talk".equals(src)) {
            java.util.regex.Matcher m = SHORT_TALK.matcher(local);
            if (m.matches()) return "talk:" + m.group(1) + "/" + local;
        }
        if ("hymn".equals(src) && DIGITS.matcher(local).matches()) return "singalong:hymn/" + number(local);
        if ("singalong".equals(src) && local.startsWith("hymn/") && DIGITS.matcher(local.substring(5)).matches())
            return "singalong:hymn/" + number(local.substring(5));
        if ("poem".equals(src) && !local.isEmpty()) return "readalong:poetry/" + local;
        if ("scripture".equals(src) && !local.isEmpty()) return "readalong:scripture/" + local;
        return s;
    }

    /** scripture, talk, poem or hymn; "" for anything else (Primary and sacred songs included). */
    static String kindOf(String id) {
        String c = canonical(id);
        int colon = c.indexOf(':');
        if (colon < 0) return "";
        String src = c.substring(0, colon), local = c.substring(colon + 1);
        if ("talk".equals(src) && !local.isEmpty()) return "talk";
        if ("readalong".equals(src) && local.startsWith("scripture/")) return "scripture";
        if ("readalong".equals(src) && local.startsWith("poetry/")) return "poem";
        if ("singalong".equals(src) && local.startsWith("hymn/")) return "hymn";
        return "";
    }

    /** "007" is 7, as home's {@code Number(...)}; a number too long for a long stays as written. */
    private static String number(String digits) {
        try { return String.valueOf(Long.parseLong(digits)); }
        catch (NumberFormatException tooLong) { return digits; }
    }
}
