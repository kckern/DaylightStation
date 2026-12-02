package net.kckern.daylight.cap.mediaservice.shell;

import java.util.List;

/**
 * The decisions behind {@link ReadingView} that need no Android (spec 5.1, 5.3, 5.4, 5.5,
 * 5.10): where to restore after a reflow (by block and the fraction into it, never by pixel),
 * when the view moves, which line of a hymn stanza is being sung, the gutter and hanging
 * indent, what each block says to TalkBack, and the hand-scroll edges fed to
 * {@link FollowScroll}. Pure.
 */
final class ReadingLayout {
    private ReadingLayout() { }

    /** A line marked {@code indent} starts with an em space. */
    static final String INDENT = " ";
    /** A wrapped poem or hymn line continues this many body ems in. */
    static final float HANG_EM = 1.5f;

    /** A place in the text: a block and how far into it (0..1). {@link #TOP} is above the first block. */
    static final class Anchor {
        static final Anchor TOP = new Anchor(-1, 0f);
        final int block;
        final float fraction;

        Anchor(int block, float fraction) { this.block = block; this.fraction = fraction; }
    }

    /** The block at {@code scrollY} (the last whose top is at or above it) and the fraction into it. */
    static Anchor anchorAt(int[] tops, int[] heights, int scrollY) {
        int n = Math.min(tops.length, heights.length);
        if (n == 0 || scrollY < tops[0]) return Anchor.TOP;
        int b = 0;
        for (int i = 0; i < n; i++) if (tops[i] <= scrollY) b = i;
        float f = heights[b] <= 0 ? 0f : (float) (scrollY - tops[b]) / heights[b];
        return new Anchor(b, Math.max(0f, Math.min(1f, f)));
    }

    /** The scroll position that puts {@code a} back at the top of the view after a reflow. */
    static int scrollFor(Anchor a, int[] tops, int[] heights) {
        int n = Math.min(tops.length, heights.length);
        if (a == null || a.block < 0 || n == 0) return 0;
        int b = Math.min(a.block, n - 1);
        return Math.max(0, tops[b] + Math.round(a.fraction * heights[b]));
    }

    /** The scroll position that keeps a block whose top is now {@code newTop} {@code offsetFromViewTop} below the view's top. */
    static int keepOnScreen(int newTop, int offsetFromViewTop) {
        return Math.max(0, newTop - offsetFromViewTop);
    }

    enum Move { NONE, GLIDE, JUMP }

    /**
     * How the view moves to {@code targetY}: never while held; a glide (or a jump when not
     * animating) when the mark moved to another block; small steps within a tall block;
     * otherwise it stays (paused, or a size change has just kept the block where it was).
     */
    static Move move(boolean following, boolean markChanged, boolean animate, boolean tall, int scrollY, int targetY) {
        if (!following || targetY == scrollY) return Move.NONE;
        if (markChanged) return animate ? Move.GLIDE : Move.JUMP;
        return tall ? Move.JUMP : Move.NONE;
    }

    /**
     * Whether the view can be moved to a block now: the view laid out with a height, and its rows
     * measured (a text just built over Loading has every row's top at 0 until its own layout, so a
     * move then lands on the first block). Otherwise the move waits for that layout.
     */
    static boolean canPlace(boolean viewLaidOut, int viewHeight, boolean contentLayoutPending, int rows, int lastRowHeight) {
        if (!viewLaidOut || viewHeight <= 0) return false;
        if (rows == 0) return true;
        return !contentLayoutPending && lastRowHeight > 0;
    }

    /** The line of a stanza being sung: the stanza's lines share its time equally (spec 4.3). */
    static int lineOf(float fraction, int lineCount) {
        if (lineCount <= 0 || Float.isNaN(fraction)) return 0;
        int line = (int) Math.floor(Math.max(0f, fraction) * lineCount);
        return Math.min(lineCount - 1, line);
    }

    /** A block's lines as one text, with where each line starts and ends in it. */
    static final class Joined {
        final String text;
        final int[] starts, ends;

        Joined(String text, int[] starts, int[] ends) { this.text = text; this.starts = starts; this.ends = ends; }
    }

    static Joined join(List<TextModel.Line> lines) {
        StringBuilder out = new StringBuilder();
        int[] starts = new int[lines.size()], ends = new int[lines.size()];
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) out.append('\n');
            starts[i] = out.length();
            TextModel.Line l = lines.get(i);
            if (l.indent) out.append(INDENT);
            out.append(l.text);
            ends[i] = out.length();
        }
        return new Joined(out.toString(), starts, ends);
    }

    /** Whether a block shows its number in the gutter: verses, and a hymn's stanzas. */
    static boolean numbered(String kind, String blockType) {
        return "verse".equals(blockType) || ("stanza".equals(blockType) && "hymn".equals(kind));
    }

    /** The longest number the gutter must hold ("" when nothing is numbered: no gutter). */
    static String widestNumber(TextModel m) {
        String widest = "";
        if (m == null) return widest;
        for (TextModel.Block b : m.blocks) {
            if (numbered(m.kind, b.type) && b.n.length() > widest.length()) widest = b.n;
        }
        return widest;
    }

    /** The number's size for a body of {@code bodySp}: small, never under 12 sp. */
    static int numberSp(int bodySp) { return Math.max(12, Math.round(bodySp * 0.7f)); }

    static int hangPx(float bodyPx) { return Math.round(bodyPx * HANG_EM); }

    /** The serif for scripture, talks and poems; the theme's family for hymns (spec 5.1, P15). */
    static boolean serif(String kind) { return !"hymn".equals(kind); }

    /** A D&C date and place line is a caption; every other note (any role, known or not) is body size. */
    static boolean captionNote(String role) { return "subtitle".equals(role); }

    /** What TalkBack reads for block {@code i}: its number and words, "Now reading, " first when marked. */
    static String description(TextModel m, int i, boolean marked) {
        if (m == null || i < 0 || i >= m.blocks.size()) return "";
        TextModel.Block b = m.blocks.get(i);
        String words;
        if (b.lines.isEmpty()) {
            words = b.text;
        } else {
            StringBuilder s = new StringBuilder();
            for (TextModel.Line l : b.lines) {
                if (s.length() > 0) s.append(' ');
                s.append(l.text);
            }
            words = s.toString();
        }
        if (numbered(m.kind, b.type) && !b.n.isEmpty()) words = b.n + " " + words;
        return marked ? TextWords.NOW_READING + ", " + words : words;
    }

    /**
     * The hand-scroll edges, between the view's touch events and {@link FollowScroll}: a drag past
     * the touch slop holds; the scroll (drag and its fling) comes to rest on idle or when a finger
     * lands on the moving text; and only scroll changes made by that hand scroll are fed to
     * {@link FollowScroll#markInView}, so the reading catching up with someone who scrolled ahead
     * never pulls them back. A hand scroll that brings the mark back follows again without
     * fighting the hand: the drag starts over (the next move past the slop holds again) and the
     * view goes to the mark only once the scroll is at rest ({@link #idle} answers true).
     */
    static final class Hand {
        private final FollowScroll follow;
        private boolean fingerDown, dragging, moving, placeOnRest;
        private long heldAt;

        Hand(FollowScroll follow) { this.follow = follow; }

        /** A finger landed. On a scroll still moving it ends that scroll (its tap is ignored). */
        void down(long now) {
            if (moving && !fingerDown) {
                moving = false;
                follow.scrollEnded(now);
            }
            fingerDown = true;
            dragging = false;
        }

        /** The finger moved past the touch slop (from the last origin). True when this changed following to held. */
        boolean dragged(long now) {
            if (dragging) return false;
            dragging = true;
            moving = true;
            boolean was = follow.following(now);
            follow.userScrolled(now);
            if (was && !follow.following(now)) {
                heldAt = now;
                placeOnRest = false;
                return true;
            }
            return false;
        }

        /** The finger lifted; a fling may go on until {@link #idle} or the next {@link #down}. */
        void up(long now) {
            fingerDown = false;
            dragging = false;
        }

        /**
         * The scroll stopped changing. Ends a hand scroll that has come to rest; true when the view
         * should now go to the mark (a hand scroll brought it back and nothing holds it).
         */
        boolean idle(long now) {
            if (fingerDown) return false;
            if (moving) {
                moving = false;
                follow.scrollEnded(now);
            }
            boolean place = placeOnRest && follow.following(now);
            placeOnRest = false;
            return place;
        }

        /** A finger is on the text or a hand scroll (drag or fling) has not come to rest. */
        boolean inMotion() { return fingerDown || moving; }

        /** The finger is moving the text (past the slop since the last origin). */
        boolean dragging() { return dragging; }

        /**
         * The scroll position changed; {@code markTopInView} is {@link FollowScroll#topInView} for the
         * marked block. Returns how long the view was held when this hand scroll brought the mark
         * back (following again; the caller takes the finger's position as the new slop origin),
         * else -1. Changes the person did not make are ignored.
         */
        long scrolled(boolean markTopInView, long now) {
            if (!moving) return -1;
            if (!follow.markInView(markTopInView, now)) return -1;
            dragging = false;
            placeOnRest = true;
            return Math.max(0, now - heldAt);
        }

        /** Following resumed some other way (chip, seek, new item) and the caller placed the view. */
        void resumed() { placeOnRest = false; }
    }

    /** Whether block {@code i} is in the marked range {@code first}..{@code last} (-1: nothing marked). */
    static boolean marked(int i, int first, int last) {
        return last >= 0 && i >= first && i <= last;
    }

    /** Whether a block's wrapped lines hang: poems, hymns, and scripture poetry (any line broken as a line). */
    static boolean hangs(String kind, TextModel.Block b) {
        if ("poem".equals(kind) || "hymn".equals(kind)) return true;
        if (b == null) return false;
        for (TextModel.Line l : b.lines) if ("line".equals(l.brk)) return true;
        return false;
    }
}
