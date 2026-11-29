package net.kckern.daylight.cap.quickinput.shell;

/** The words of the share card for a YouTube playlist, and the whole-playlist switch. Pure. */
final class PlaylistCard {
    private PlaylistCard() { }

    enum Scope { WHOLE, JUST_THIS }

    /** The switch starts on the whole playlist: a video shared from inside a playlist plays on from it. */
    static Scope defaultScope() { return Scope.WHOLE; }

    static final String WHOLE_WORDS = "Whole playlist";
    static final String JUST_THIS_WORDS = "Just this video";

    static String count(int n) { return n == 1 ? "1 video" : n + " videos"; }

    /** A playlist link's second line: "Playlist · 24 videos", then the backend's note when capped ("Playing the first 50"). */
    static String playlistLine(int count, boolean capped, String note) {
        String line = "Playlist \u00b7 " + count(count);
        if (capped && note != null && !note.trim().isEmpty()) line += "\n" + note.trim();
        return line;
    }

    /** A video inside a playlist: "From <playlist> · 24 videos". */
    static String fromLine(String playlistTitle, int count) {
        String t = playlistTitle == null || playlistTitle.trim().isEmpty() ? "a playlist" : playlistTitle.trim();
        return "From " + t + " \u00b7 " + count(count);
    }

    static String scopeWords(Scope s) { return s == Scope.WHOLE ? WHOLE_WORDS : JUST_THIS_WORDS; }
}
