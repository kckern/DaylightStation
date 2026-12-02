package net.kckern.daylight.cap.mediaservice.shell;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * What Keep offers for an item (2026-11-27: the owner wanted one music track and Keep kept
 * its whole two-track album). A music track: "Keep this track", then "Keep the album". A
 * book, a talk or a course: the whole of it, always (a part alone is no use offline). An
 * album or a playlist from its page: the album or list. On mobile data with downloads held
 * to Wi-Fi, the keep sheet also offers "Download now on mobile data (this time)". Pure.
 */
final class KeepChoices {
    private KeepChoices() { }

    static final String TRACK = "track", ALBUM = "album", BOOK = "book", LIST = "list";

    /**
     * @param kind    the item's kind (MediaKind words: "music"/"track", "book", "album", "playlist", …)
     * @param isTrack the item is one track or part (a row, Now playing's item), not a page's whole
     */
    static List<String> of(String kind, boolean isTrack) {
        String k = MediaKind.normal(kind);
        if (MediaKind.spoken(kind) || "book".equals(k) || "part".equals(k)) return Collections.singletonList(BOOK);
        if ("playlist".equals(k)) return Collections.singletonList(LIST);
        if (isTrack) return Arrays.asList(TRACK, ALBUM);
        return Collections.singletonList(ALBUM);
    }

    /** The row's words for a choice. */
    static String words(String choice) {
        switch (choice) {
            case TRACK: return "Keep this track";
            case BOOK: return "Keep the book";
            case LIST: return "Keep the playlist";
            default: return "Keep the album";
        }
    }

    // ── scripture, talks, poems and hymns (readalong spec 6.1, 12) ──────────────

    /**
     * What Keep offers for a text item playing now: the item ("Keep this chapter", "Keep this talk",
     * "Keep this poem", "Keep this hymn"), then its whole when one is known ({@code wholeId}: the
     * book, the conference, the collection). A hymn is music: the hymn, and the playlist it plays
     * from ({@code playlistId}), never the hymnal. No whole volume is offered.
     */
    static List<String> ofText(String textKind, String wholeId, String playlistId) {
        if ("hymn".equals(textKind)) {
            // home's hymnal (a text: list) is never "the playlist": it would keep every hymn
            boolean playlist = playlistId != null && playlistId.contains(":") && !playlistId.startsWith("text:");
            return playlist ? Arrays.asList(TRACK, LIST) : Collections.singletonList(TRACK);
        }
        return wholeId != null && !wholeId.isEmpty() ? Arrays.asList(TRACK, ALBUM) : Collections.singletonList(TRACK);
    }

    /** A scripture book's list: {@code text:scripture/<vol>/<book>}, never a volume or anything deeper. */
    private static final java.util.regex.Pattern BOOK_LIST = java.util.regex.Pattern.compile("^text:scripture/[^/]+/[^/]+$");

    /** A text item's row words: "Keep this chapter" · "Keep Alma" · "Keep October 2025" · "Keep the collection" · "Keep the playlist". */
    static String textWords(String choice, String textKind, String wholeName) {
        switch (choice) {
            case TRACK: return TextRows.keepOneWords(textKind);
            case LIST: return words(LIST);
            default: return TextRows.keepWholeWords("poem".equals(textKind) ? "" : wholeName);
        }
    }

    /**
     * The whole a text item is kept with: a scripture chapter's book (the {@code text:scripture/…}
     * list it plays from; none when it plays alone), a talk's conference and a poem's collection
     * (from the item's own id, whatever list it plays from: a speaker's talks are not a
     * conference). A hymn has none. "" for none.
     */
    static String textWhole(String textKind, String mediaId, String listId) {
        switch (textKind == null ? "" : textKind) {
            case "scripture": return listId != null && BOOK_LIST.matcher(listId).matches() ? listId : "";
            case "talk":
            case "poem": return TextRows.container(mediaId);
            default: return "";
        }
    }

    /** The whole's name in "Keep Alma", "Keep October 2025": a chapter's book from its title, a talk's conference (its album). */
    static String textWholeName(String textKind, String title, String album) {
        if ("scripture".equals(textKind)) {
            try { return TextRows.bookName(new org.json.JSONObject().put("title", title == null ? "" : title)); }
            catch (org.json.JSONException never) { return ""; }
        }
        return "talk".equals(textKind) && album != null ? album : "";
    }

    /** The sheet offers "Download now on mobile data (this time)": on mobile data, with keeps held to Wi-Fi. */
    static boolean offerMobileOnce(boolean onMobile, boolean mobileAllowed) {
        return onMobile && !mobileAllowed;
    }

    /** How long a "mobile data this time" outlives the sync it starts, whose index does not list the new keep yet. */
    static final long MOBILE_ONCE_GRACE_MS = 90_000;

    /**
     * The "this time" ends once everything is ready, but not within the grace period after it
     * was asked: the sync that "Download now" starts sees every older keep ready and would end
     * it before the keep just chosen is listed, leaving that keep waiting for Wi-Fi.
     */
    static boolean mobileOnceDone(boolean allReady, long askedAt, long now) {
        return !mobileOnceOn(askedAt, now) || (allReady && (askedAt <= 0 || now - askedAt > MOBILE_ONCE_GRACE_MS));
    }

    /**
     * The flag still means something: {@code askedAt} and {@code now} are {@code elapsedRealtime}
     * (monotonic, reset by a reboot), so a "now" before it was asked means the phone restarted
     * since, and mobile data is not allowed any more. 0 is a flag from before the time was kept.
     */
    static boolean mobileOnceOn(long askedAt, long now) {
        return askedAt <= 0 || now >= askedAt;
    }

    /** A sheet is needed: more than one thing to keep, or the mobile-data choice to make. */
    static boolean asks(List<String> choices, boolean mobileOnce) {
        return choices.size() > 1 || mobileOnce;
    }

    /** The suffix that marks a keep of one track, so it never shares a keep attempt with its album's. */
    private static final String ONE = "#track";

    /** The keep id for "Keep this track" of {@code mediaId} ("p:plex:20|plex:9"). */
    static String trackKeepId(String mediaId) { return mediaId == null ? "" : mediaId.endsWith(ONE) ? mediaId : mediaId + ONE; }

    /** The id the payload is asked with: the keep id without the one-track mark. */
    static String baseId(String keepId) {
        return keepId != null && keepId.endsWith(ONE) ? keepId.substring(0, keepId.length() - ONE.length()) : keepId;
    }

    /** The payload's {@code only} for a keep id: the one track's content id, or empty for the whole. */
    static List<String> onlyOf(String keepId) {
        if (keepId == null || !keepId.endsWith(ONE)) return Collections.emptyList();
        String base = baseId(keepId);
        String id = base.length() > 2 && base.charAt(1) == ':' ? base.substring(2) : base;
        int bar = id.indexOf('|');
        if (bar >= 0) id = id.substring(0, bar);
        return id.isEmpty() ? Collections.emptyList() : Collections.singletonList(id);
    }
}
