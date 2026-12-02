package net.kckern.daylight.cap.mediaservice.shell;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Every page action, row tap, row menu and Now playing control by the item's kind
 * (ops:docs/superpowers/specs/2026-11-26-phone-lookup-and-browse.md §8). The kind is
 * home's (the payload tags each entry from home's library kinds): album, playlist, station,
 * artist (music); author, book, part (books); speaker, series, lecture (talks and courses);
 * chapter, verse, scripture-book (scripture), hymn, poem (readalong spec 10.1; a conference
 * talk is a lecture whose row carries its textKind); talk-speaker, home's list of one
 * speaker's conference talks (a plain list page: no person page, no actions, its talks
 * played from the tapped one in home's order); collection, a level of the text library
 * that lists its rows (Scripture, a volume, General Conference, Hymns, Poems: readalong spec 8.2).
 *
 * <p>A detail page's actions are an {@link ActionSet}: one primary action (a filled
 * circular button at the header's edge), at most four secondary icon buttons under the
 * header, and the rarer ones in a ⋮ overflow. No pills. Pure.
 */
final class MediaKind {
    private MediaKind() { }

    enum Action {
        PLAY, RESUME, CONTINUE, SHUFFLE_ARTIST,
        SHUFFLE, PLAY_ON, KEEP, SPEED, CHAPTERS,
        PLAY_FROM_START, MARK_FINISHED, ADD_TO_PLAYLISTS
    }

    enum Tap { PLAY_FROM_HERE, OPEN, NONE }

    enum RowAction { PLAY_NEXT, ADD_TO_QUEUE, GO_TO_ALBUM, GO_TO_ARTIST, KEEP_TRACK, KEEP_ALBUM, PLAY_FROM_HERE, MARK_FINISHED_UP_TO_HERE, MARK_WATCHED, MARK_UNWATCHED,
        /** A video row's sheet (Phase B1): the verbs a film or an episode has that a track does not. */
        PLAY, PLAY_ON, PLAY_FROM_START,
        /** A verse found by search: its words to the clipboard (readalong spec 10.3). */
        COPY }

    static final int MAX_SECONDARY = 4;

    /** A page's actions: the primary (null for none), the icon row, the overflow. */
    static final class ActionSet {
        final Action primary;
        final List<Action> secondary, overflow;
        ActionSet(Action primary, List<Action> secondary, List<Action> overflow) {
            if (secondary.size() > MAX_SECONDARY) throw new IllegalArgumentException("at most " + MAX_SECONDARY + " secondary actions");
            this.primary = primary;
            this.secondary = Collections.unmodifiableList(secondary);
            this.overflow = Collections.unmodifiableList(overflow);
        }
        boolean has(Action a) { return primary == a || secondary.contains(a) || overflow.contains(a); }
    }

    private static final ActionSet NONE = new ActionSet(null, Collections.emptyList(), Collections.emptyList());

    /** The older words a link or a cached row may still carry ("books", "albums"…), as kinds. */
    static String normal(String kind) {
        if (kind == null) return "";
        switch (kind) {
            case "books": return "book";
            case "albums": case "kept": case "tracks": return "album";
            case "artists": return "artist";
            case "playlists": return "playlist";
            case "talks": return "series";
            // A scripture book found by search opens the same book page as the library's (its chapter grid).
            case "scripture-book": return "book";
            default: return kind;
        }
    }

    /**
     * A detail page's actions. {@code started}: an author with a book started (Continue
     * <book>), or a book with a place in it (Resume rather than Play).
     */
    static ActionSet actions(String kind, boolean started) {
        switch (normal(kind)) {
            case "album": case "playlist":
                return new ActionSet(Action.PLAY, Arrays.asList(Action.SHUFFLE, Action.PLAY_ON, Action.KEEP),
                        Collections.singletonList(Action.ADD_TO_PLAYLISTS));
            case "station":
                return new ActionSet(Action.PLAY, Arrays.asList(Action.PLAY_ON, Action.KEEP), Collections.emptyList());
            case "artist":
                return new ActionSet(Action.SHUFFLE_ARTIST, Collections.emptyList(), Collections.emptyList());
            case "author": case "speaker":
                return started ? new ActionSet(Action.CONTINUE, Collections.emptyList(), Collections.emptyList()) : NONE;
            case "book":
                return new ActionSet(started ? Action.RESUME : Action.PLAY,
                        Arrays.asList(Action.PLAY_ON, Action.KEEP, Action.SPEED, Action.CHAPTERS),
                        started ? Arrays.asList(Action.PLAY_FROM_START, Action.MARK_FINISHED) : Collections.singletonList(Action.MARK_FINISHED));
            case "series":
                return new ActionSet(Action.RESUME, Arrays.asList(Action.PLAY_ON, Action.KEEP), Collections.emptyList());
            // A film or an episode: play or resume, on this phone or a screen; never shuffled, never kept (D6).
            case "movie": case "episode":
                return new ActionSet(started ? Action.RESUME : Action.PLAY, Collections.singletonList(Action.PLAY_ON),
                        started ? Arrays.asList(Action.PLAY_FROM_START, Action.MARK_FINISHED) : Collections.singletonList(Action.MARK_FINISHED));
            // A show or a season plays its queue in order (the backend's: unwatched first).
            case "show": case "season":
                return new ActionSet(Action.PLAY, Collections.singletonList(Action.PLAY_ON), Collections.emptyList());
            default:
                return NONE;
        }
    }

    /**
     * A page's actions, and whether the page is a scripture book of the text library
     * (readalong spec 8.2): its chapters are the grid under the header, so it has no Chapters
     * button (Play on · Keep · Speed only).
     */
    static ActionSet actions(String kind, boolean started, boolean textBook) {
        ActionSet set = actions(kind, started);
        if (!textBook || !set.secondary.contains(Action.CHAPTERS)) return set;
        List<Action> secondary = new java.util.ArrayList<>(set.secondary);
        secondary.remove(Action.CHAPTERS);
        return new ActionSet(set.primary, secondary, set.overflow);
    }

    /**
     * A text row's press and hold on a page of the text library (readalong spec 8.2): a
     * chapter, a conference talk (a lecture), a hymn, a poem. The search sheet's verbs without
     * Go to album (the page is the album) or Copy (no verse was found). Empty for anything else.
     */
    static List<RowAction> textRowMenu(String rowKind) {
        switch (normal(rowKind)) {
            case "chapter": case "lecture":
                return Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK);
            case "hymn":
                return Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON, RowAction.KEEP_TRACK);
            case "poem":
                return Arrays.asList(RowAction.PLAY_ON, RowAction.KEEP_TRACK);
            default:
                return Collections.emptyList();
        }
    }

    /** Whether a level of this kind is a detail page (a header about one thing), not a list. */
    static boolean detail(String kind) {
        switch (normal(kind)) {
            case "album": case "playlist": case "station": case "artist": case "author": case "speaker": case "book": case "series":
            case "movie": case "show": case "season": case "episode":
                return true;
            default:
                return false;
        }
    }

    /** A page about a person (portrait, facts, summary), not a collection. */
    static boolean aboutPerson(String kind) {
        String k = normal(kind);
        return k.equals("artist") || k.equals("author") || k.equals("speaker");
    }

    /** An author or a speaker: their books' lengths and progress are asked with the header. */
    static boolean hasBooks(String kind) {
        String k = normal(kind);
        return k.equals("author") || k.equals("speaker");
    }

    /** Spoken word: a book, a talk, a course, and the people and libraries of them; scripture and a poem (a hymn is sung). */
    static boolean spoken(String kind) {
        switch (normal(kind)) {
            case "book": case "part": case "author": case "series": case "speaker": case "lecture":
            case "library-books": case "library-talks": case "talk-speaker":
            case "chapter": case "verse": case "scripture-book": case "poem":
                return true;
            default:
                return false;
        }
    }

    /** A video page's kind, or a video library's (Movies, Shows): never music, never spoken word. */
    static boolean isVideo(String kind) {
        switch (normal(kind)) {
            case "movie": case "show": case "season": case "episode": case "library-movies": case "library-shows": return true;
            default: return false;
        }
    }

    /** A video row's ⋮ / long-press sheet: play, queue, play on a screen, mark; never Shuffle or Keep (D6). */
    static List<RowAction> videoRowMenu(String rowKind) {
        switch (normal(rowKind)) {
            case "movie": case "episode":
                return Arrays.asList(RowAction.PLAY, RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON,
                        RowAction.PLAY_FROM_START, RowAction.MARK_WATCHED, RowAction.MARK_UNWATCHED);
            case "show": case "season":
                return Arrays.asList(RowAction.PLAY, RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON);
            default:
                return Collections.emptyList();
        }
    }

    /** A video row's tap: its page (the page has Play), whatever the kind. */
    static Tap videoTap(String rowKind) {
        return isVideo(rowKind) ? Tap.OPEN : Tap.NONE;
    }

    /** Whether a station's page lists its tracks: it does not (they are sequenced at home). */
    static boolean listsRows(String kind) {
        String k = normal(kind);
        // A film's or an episode's page is about the one thing; a station's songs are sequenced at home.
        return !"station".equals(k) && !"movie".equals(k) && !"episode".equals(k);
    }

    /** A row's tap on a page of {@code pageKind}. */
    static Tap rowTap(String pageKind, boolean rowBrowsable, boolean rowPlayable) {
        if (!listsRows(pageKind)) return Tap.NONE;
        if (rowBrowsable) return Tap.OPEN;
        return rowPlayable ? Tap.PLAY_FROM_HERE : Tap.NONE;
    }

    /** A playable row's ⋮ menu on a page of {@code pageKind} (empty: no ⋮). */
    static List<RowAction> rowMenu(String pageKind) {
        switch (normal(pageKind)) {
            case "album": case "playlist":
                return Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.GO_TO_ALBUM, RowAction.GO_TO_ARTIST,
                        RowAction.KEEP_TRACK, RowAction.KEEP_ALBUM);
            case "book":
                return Arrays.asList(RowAction.PLAY_FROM_HERE, RowAction.MARK_FINISHED_UP_TO_HERE);
            case "series":
                return Arrays.asList(RowAction.MARK_WATCHED, RowAction.MARK_UNWATCHED);
            default:
                return Collections.emptyList();
        }
    }

    /** A search row's ⋮: music tracks get the music menu; a book part or a lecture none (never Play next). */
    static List<RowAction> searchRowMenu(String rowKind) {
        return searchRowMenu(rowKind, null);
    }

    /**
     * A search row's press and hold, by its kind and home's textKind (empty for anything not
     * text). Music tracks get the music menu; a text row the verbs of readalong spec 10.3: a
     * chapter, a verse, a conference talk (a lecture with a textKind), a hymn, a poem. A book
     * part, a Plex lecture, a scripture book and a speaker none (the last two open a page).
     */
    static List<RowAction> searchRowMenu(String rowKind, String textKind) {
        switch (normal(rowKind)) {
            case "track":
                return Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.GO_TO_ALBUM, RowAction.GO_TO_ARTIST,
                        RowAction.KEEP_TRACK, RowAction.KEEP_ALBUM);
            case "chapter":
                return Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK, RowAction.KEEP_ALBUM, RowAction.GO_TO_ALBUM);
            case "verse":
                return Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.COPY, RowAction.GO_TO_ALBUM);
            case "lecture":
                return textKind == null || textKind.isEmpty() ? Collections.emptyList()
                        : Arrays.asList(RowAction.PLAY_FROM_START, RowAction.PLAY_ON, RowAction.KEEP_TRACK, RowAction.GO_TO_ALBUM);
            case "hymn":
                return Arrays.asList(RowAction.PLAY_NEXT, RowAction.ADD_TO_QUEUE, RowAction.PLAY_ON, RowAction.KEEP_TRACK);
            case "poem":
                return Arrays.asList(RowAction.PLAY_ON, RowAction.KEEP_TRACK);
            default:
                return Collections.emptyList();
        }
    }

    /** The three kinds of what is playing: the video flag decides the third, never a length. */
    static final String MUSIC = "music", SPOKEN = "spoken", VIDEO = "video";

    /** What is playing: a video (by the payload's flag, whatever its length or resumability), else spoken word, else music. */
    static String kindOf(boolean video, boolean longForm) {
        return video ? VIDEO : longForm ? SPOKEN : MUSIC;
    }

    /** Kinds held in their own order (no shuffle, no repeat-all, no radio): spoken word and video. */
    static boolean keepsOrder(String kind) { return SPOKEN.equals(kind) || VIDEO.equals(kind); }

    /** Whether an item of this kind may be kept on the phone: a video is never kept (it streams from home). */
    static boolean keepable(String kind) { return !VIDEO.equals(kind); }

    /**
     * Now playing's controls: music has shuffle, repeat, lyrics and crossfade; spoken word and
     * video have speed and jumps instead (a video has no chapters or lyrics, and a film is not
     * shuffled, repeated or crossfaded).
     */
    static final class Controls {
        final boolean shuffle, repeat, lyrics, crossfade, speed, jumps;
        Controls(boolean seeks) {
            shuffle = !seeks;
            repeat = !seeks;
            lyrics = !seeks;
            crossfade = !seeks;
            speed = seeks;
            jumps = seeks;
        }
    }

    static Controls controls(boolean spoken) { return new Controls(spoken); }

    static Controls controls(String kind) { return new Controls(!MUSIC.equals(kind)); }

    /** What a row opened from a level is: a library's authors or artists, their books or albums, a list source's playlists. */
    static String childKind(String parentKind, String id) {
        // A list source's entries are playlists (reached as a:<skip>|<id>); a source is a list of lists.
        if (id.startsWith("s:")) return "lists";
        if ("lists".equals(parentKind)) return "playlist";
        if (id.startsWith("a:")) return "lists";
        switch (normal(parentKind)) {
            case "library-books": return "author";
            case "library-talks": return "speaker";
            case "library": return "artist";
            case "library-movies": return "movie";
            case "library-shows": return "show";
            case "show": return "season";
            case "season": return "episode";
            case "author": return "book";
            case "speaker": return "series";
            case "talk-speaker": return "lecture";
            case "artist": return "album";
            default: return "album";
        }
    }

    /** "First book" / "Last book" at a swipe's edge, by the kind being paged. */
    static String edgeWord(String kind, boolean first) {
        String what;
        switch (normal(kind)) {
            case "author": what = "author"; break;
            case "speaker": case "talk-speaker": what = "speaker"; break;
            case "book": what = "book"; break;
            case "series": what = "course"; break;
            case "movie": what = "film"; break;
            case "show": what = "show"; break;
            case "season": what = "season"; break;
            case "episode": what = "episode"; break;
            case "chapter": what = "chapter"; break;
            case "poem": what = "poem"; break;
            case "artist": what = "artist"; break;
            case "playlist": case "station": what = "playlist"; break;
            default: what = "album";
        }
        return (first ? "First " : "Last ") + what;
    }
}
