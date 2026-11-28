package net.kckern.daylight.cap.quickinput.shell;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Where a share can go: the screens (a video that can be cast) or the Journal (anything else: a Plex
 * link, an article, plain text). Decided from the backend's preview ({@code castable}); while it loads
 * nothing is decided; when it failed outright the text itself says (a YouTube link still goes to the
 * screens, anything else offers the Journal). Pure.
 */
final class ShareDecision {
    private ShareDecision() { }

    enum Route { UNDECIDED, SCREENS, JOURNAL }

    /**
     * @param castable the preview's answer, or null when it gave none
     * @param loading  the preview has not landed (or failed) yet
     */
    static Route of(Boolean castable, boolean loading, String text) {
        if (castable != null) return castable ? Route.SCREENS : Route.JOURNAL;
        if (loading) return Route.UNDECIDED;
        return youtubeLink(text) ? Route.SCREENS : Route.JOURNAL;
    }

    private static final Pattern URL = Pattern.compile("https?://[^\\s<>\"'()\\[\\]{}]+", Pattern.CASE_INSENSITIVE);

    static boolean youtubeLink(String text) {
        String host = host(text);
        return host.equals("youtu.be") || host.equals("youtube.com") || host.endsWith(".youtube.com");
    }

    /** The first link's host without "www.", or "". */
    static String host(String text) {
        Matcher m = URL.matcher(text == null ? "" : text);
        if (!m.find()) return "";
        try {
            String h = new URI(m.group()).getHost();
            if (h == null) return "";
            h = h.toLowerCase(Locale.ROOT);
            return h.startsWith("www.") ? h.substring(4) : h;
        } catch (java.net.URISyntaxException unreadable) {
            return "";
        }
    }

    /** The card's title: the page title when there is one, else the text's first line; a link shows as its host, never in full. */
    static String cardTitle(String title, String text) {
        if (title != null && !title.trim().isEmpty()) return title.trim();
        String body = text == null ? "" : text.trim();
        String host = host(body);
        if (!host.isEmpty() && URL.matcher(body.split("\\R", 2)[0]).find()) {
            String rest = URL.matcher(body.split("\\R", 2)[0]).replaceAll("").trim();
            return rest.isEmpty() ? host : rest.length() > 80 ? rest.substring(0, 79) + "…" : rest;
        }
        String first = body.split("\\R", 2)[0].trim();
        return first.length() > 80 ? first.substring(0, 79) + "…" : first;
    }

    static String saveWords(String label) { return "Save to " + label; }

    static String savedWords(String label) { return "Saved to " + label; }

    static String failedWords(String label, String reason) {
        if ("daily_limit".equals(reason)) return label + "\u2019s daily limit reached \u00b7 Try again later";
        if ("device_not_allowed".equals(reason)) return "This phone can\u2019t save to the " + label;
        return "unavailable".equals(reason) ? "Couldn\u2019t save to " + label + " \u00b7 Try again later" : failedWords(label);
    }

    static String failedWords(String label) { return "Couldn’t save to " + label + " · Try again"; }
}
