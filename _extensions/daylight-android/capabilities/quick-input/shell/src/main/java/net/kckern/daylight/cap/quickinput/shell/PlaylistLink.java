package net.kckern.daylight.cap.quickinput.shell;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * "Just this video" for a YouTube link that sits inside a playlist: the same link with its playlist parts
 * ({@code list=} and {@code index=}) stripped, because the backend has no scope field and reads a bare video link
 * as one video. Every other part of the text, and every other query parameter, stays as it was. Pure.
 */
final class PlaylistLink {
    private PlaylistLink() { }

    private static final Pattern URL = Pattern.compile("https?://[^\\s<>\"'()\\[\\]{}]+", Pattern.CASE_INSENSITIVE);
    private static final String TRAILING = ".,;:!?";

    /** Whether the text's first link is a YouTube link carrying a playlist ({@code list=}). */
    static boolean inPlaylist(String text) {
        String link = firstLink(text);
        return link != null && isYoutube(link) && !stripLink(link).equals(link) && hasParam(link, "list");
    }

    /** The text with its first link stripped of {@code list=} and {@code index=}; unchanged when it is not a YouTube link. */
    static String strip(String text) {
        if (text == null) return "";
        Matcher m = URL.matcher(text);
        if (!m.find()) return text;
        String raw = m.group();
        String link = raw;
        String tail = "";
        while (!link.isEmpty() && TRAILING.indexOf(link.charAt(link.length() - 1)) >= 0) {
            tail = link.charAt(link.length() - 1) + tail;
            link = link.substring(0, link.length() - 1);
        }
        if (!isYoutube(link)) return text;
        return text.substring(0, m.start()) + stripLink(link) + tail + text.substring(m.end());
    }

    private static String firstLink(String text) {
        if (text == null) return null;
        Matcher m = URL.matcher(text);
        if (!m.find()) return null;
        String link = m.group();
        while (!link.isEmpty() && TRAILING.indexOf(link.charAt(link.length() - 1)) >= 0) link = link.substring(0, link.length() - 1);
        return link;
    }

    private static boolean isYoutube(String link) {
        try {
            String h = new URI(link).getHost();
            if (h == null) return false;
            h = h.toLowerCase(Locale.ROOT);
            return h.equals("youtu.be") || h.equals("youtube.com") || h.endsWith(".youtube.com");
        } catch (java.net.URISyntaxException bad) {
            return false;
        }
    }

    private static boolean hasParam(String link, String name) {
        int q = link.indexOf('?');
        if (q < 0) return false;
        String query = link.substring(q + 1);
        int hash = query.indexOf('#');
        if (hash >= 0) query = query.substring(0, hash);
        for (String pair : query.split("&")) if (pair.equals(name) || pair.startsWith(name + "=")) return true;
        return false;
    }

    private static String stripLink(String link) {
        int q = link.indexOf('?');
        if (q < 0) return link;
        String head = link.substring(0, q);
        String rest = link.substring(q + 1);
        String fragment = "";
        int hash = rest.indexOf('#');
        if (hash >= 0) { fragment = rest.substring(hash); rest = rest.substring(0, hash); }
        List<String> keep = new ArrayList<>();
        for (String pair : rest.split("&")) {
            if (pair.isEmpty()) continue;
            String key = pair.contains("=") ? pair.substring(0, pair.indexOf('=')) : pair;
            if (key.equals("list") || key.equals("index")) continue;
            keep.add(pair);
        }
        return head + (keep.isEmpty() ? "" : "?" + String.join("&", keep)) + fragment;
    }
}
