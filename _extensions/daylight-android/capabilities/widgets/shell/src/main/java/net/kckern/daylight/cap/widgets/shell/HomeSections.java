package net.kckern.daylight.cap.widgets.shell;

/**
 * The phone home's sections and the bottom bar's order (design sweep D2): Play, Capture,
 * Connect, Services, Play first and the section a cold start opens on. A device with game
 * actions (the game tablet) has a fifth, Games, after Play. A section keeps its number
 * (0 Services, 1 Capture, 2 Play, 3 Connect, 4 Games: what the page builder and the loads
 * answer by); the bar and the sideways flick follow {@link #order}. Pure.
 */
final class HomeSections {
    static final int SERVICES = 0, CAPTURE = 1, PLAY = 2, CONNECT = 3, GAMES = 4;
    static final String[] NAMES = { "Services", "Capture", "Play", "Connect", "Games" };
    /** The bar, left to right, on a device without games. */
    static final int[] ORDER = { PLAY, CAPTURE, CONNECT, SERVICES };
    private static final int[] ORDER_WITH_GAMES = { PLAY, GAMES, CAPTURE, CONNECT, SERVICES };

    /** The bar, left to right. */
    static int[] order(boolean games) { return games ? ORDER_WITH_GAMES : ORDER; }

    private HomeSections() { }

    /** The section a cold start opens on. */
    static int first() { return PLAY; }

    /** Where {@code section} stands in the bar. */
    static int position(int section) { return position(section, false); }

    static int position(int section, boolean games) {
        int[] order = order(games);
        for (int i = 0; i < order.length; i++) if (order[i] == section) return i;
        return 0;
    }

    /** The section a flick {@code direction} (+1 toward the right of the bar) lands on: the same one at an end. */
    static int step(int section, int direction) { return step(section, direction, false); }

    static int step(int section, int direction, boolean games) {
        int[] order = order(games);
        int at = Math.max(0, Math.min(order.length - 1, position(section, games) + direction));
        return order[at];
    }

    /** A saved section, or the first when it is not one (Games, on a device without games). */
    static int restored(int saved) { return restored(saved, false); }

    static int restored(int saved, boolean games) {
        for (int s : order(games)) if (s == saved) return saved;
        return first();
    }

    /** What TalkBack says for a destination: "Play, tab 1 of 4, selected". */
    static String spoken(int section, boolean selected) { return spoken(section, selected, false); }

    static String spoken(int section, boolean selected, boolean games) {
        return NAMES[section] + ", tab " + (position(section, games) + 1) + " of " + order(games).length + (selected ? ", selected" : "");
    }
}
