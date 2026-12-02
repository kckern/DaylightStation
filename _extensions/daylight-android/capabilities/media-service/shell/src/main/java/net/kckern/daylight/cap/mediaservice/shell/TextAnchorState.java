package net.kckern.daylight.cap.mediaservice.shell;

import java.util.Map;

/**
 * What "The reading is here" does to this phone's anchors (spec 4.4), apart from the screen:
 * making one (refused where it is made when out of order), home's answer to it, and a text
 * answer arriving (a refusal said later, anchors home now has). {@link TextStage} holds one and
 * saves or re-fits when it says so. Pure.
 */
final class TextAnchorState {
    /** What an answer changed: the text to draw from (home's timing when it took the anchor), whether to save, whether to re-fit. */
    static final class Applied {
        final TextModel model;
        final boolean save, refit;

        Applied(TextModel model, boolean save, boolean refit) { this.model = model; this.save = save; this.refit = refit; }
    }

    private final TextAnchors anchors;

    TextAnchorState(TextAnchors anchors) { this.anchors = anchors; }

    TextAnchors anchors() { return anchors; }

    /** This phone's anchors for the item's text (block → ms). */
    Map<Integer, Long> local(String id, TextModel m) {
        return m == null ? java.util.Collections.emptyMap() : anchors.of(id, m.rev);
    }

    /**
     * An anchor on {@code block} at {@code positionMs}: recorded when it keeps the blocks in order
     * with this phone's anchors and home's ({@code accepted}), else nothing changes. Null when there
     * is nothing to anchor (no text or rev, no timing yet, an untimed block).
     */
    TextStage.Made make(TextModel m, String id, String kind, long[] starts, int block, long positionMs) {
        if (m == null || id == null || id.isEmpty() || m.rev.isEmpty() || TextStage.Rules.seekTarget(starts, block) < 0 || positionMs < 0) return null;
        long delta = TextStage.Rules.anchorDelta(starts, block, positionMs);
        boolean ok = anchors.put(id, m.rev, block, positionMs, TextStage.Rules.homeAnchors(m));
        return new TextStage.Made(id, m.rev, kind, block, positionMs, delta, ok);
    }

    /**
     * Home's (or the payload's) answer to {@code made}. {@code current}/{@code currentId}: the text
     * drawn now. Refused: only that anchor goes (a newer press on the block stays). Taken: home's
     * merged timing replaces the drawn text's when it is the same item and rev, and anchors home
     * now has go. Queued or unanswered: the anchor stays here.
     */
    Applied onReply(TextModel current, String currentId, TextStage.Made made, TextStage.AnchorReply r) {
        boolean isCurrent = current != null && made != null && made.id.equals(currentId) && made.rev.equals(current.rev);
        if (made == null || r == null) return new Applied(current, false, false);
        TextModel model = current;
        boolean save = false, retimed = false;
        if (r.kind == TextStage.AnchorReply.Kind.REFUSED) {
            save = anchors.remove(made.id, made.rev, made.block, made.positionMs);
        } else if (r.kind == TextStage.AnchorReply.Kind.NOW && r.timing != null && isCurrent) {
            model = current.withTiming(r.timing);
            retimed = true;
            save = anchors.reconcile(made.id, model.rev, TextStage.Rules.homeAnchors(model));
        }
        return new Applied(model, save, isCurrent && (save || retimed));
    }

    /**
     * Home's text for {@code id} arrived: a refusal said once since ({@code anchorRefused}, which
     * does not say which anchor) clears the item's anchors here; anchors home now has go. True when
     * something changed (save).
     */
    boolean onText(String id, TextModel m, boolean anchorRefused) {
        if (m == null) return false;
        boolean changed = anchorRefused && anchors.clear(id);
        changed |= anchors.reconcile(id, m.rev, TextStage.Rules.homeAnchors(m));
        return changed;
    }
}
