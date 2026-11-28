package net.kckern.daylight.cap.quickinput.shell;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What the share sheet draws when the preview is slow or fails: never the bare link. A quiet name
 * for the kind of video ("YouTube video", else "Video", from the link's host) and, for a YouTube link,
 * the picture YouTube serves for its id (https only), so the card is a card and the link text is not
 * its title. A late preview still replaces it until Send. Pure.
 */
final class PreviewFallback {
    final String title;
    /** An https picture address, or null. */
    final String thumbnail;

    private PreviewFallback(String title, String thumbnail) {
        this.title = title;
        this.thumbnail = thumbnail;
    }

    private static final Pattern URL = Pattern.compile("https?://[^\\s<>\"'()\\[\\]{}]+", Pattern.CASE_INSENSITIVE);
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{11}");
    private static final Pattern PATH_ID = Pattern.compile("^/(?:shorts|embed|live|v)/([A-Za-z0-9_-]{11})(?:[/?#].*)?$");

    static PreviewFallback of(String shared) {
        String text = shared == null ? "" : shared.trim();
        Matcher m = URL.matcher(text);
        if (!m.find()) {
            String first = text.split("\\R", 2)[0].trim();
            return new PreviewFallback(first.isEmpty() ? "Video" : first.length() > 80 ? first.substring(0, 79) + "…" : first, null);
        }
        String link = m.group();
        while (!link.isEmpty() && ".,;:!?".indexOf(link.charAt(link.length() - 1)) >= 0) link = link.substring(0, link.length() - 1);
        String host, path, query;
        try {
            URI u = new URI(link);
            host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
            path = u.getRawPath() == null ? "" : u.getRawPath();
            query = u.getRawQuery() == null ? "" : u.getRawQuery();
        } catch (java.net.URISyntaxException unreadable) {
            return new PreviewFallback("Video", null);
        }
        boolean short_ = host.equals("youtu.be");
        boolean youtube = short_ || host.equals("youtube.com") || host.endsWith(".youtube.com");
        if (!youtube) return new PreviewFallback("Video", null);
        String id = null;
        if (short_) {
            Matcher p = Pattern.compile("^/([A-Za-z0-9_-]{11})(?:[/?#].*)?$").matcher(path);
            if (p.matches()) id = p.group(1);
        } else {
            Matcher p = PATH_ID.matcher(path);
            if (p.matches()) id = p.group(1);
            for (String pair : query.split("&")) {
                if (id == null && pair.startsWith("v=") && ID.matcher(pair.substring(2)).matches()) id = pair.substring(2);
            }
        }
        return new PreviewFallback("YouTube video", id == null ? null : net.kckern.daylight.shellkit.YoutubeThumb.best(id));
    }
}
