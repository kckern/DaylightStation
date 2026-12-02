package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.Player;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * What a Media3 player call means for a screen: one screen-command request per call,
 * in the payload's vocabulary (ScreenRemote). Pure, so a JVM test reads the mapping
 * without a Looper; ScreenPlayer only sends what is built here.
 *
 * Every request names the queue entry by its queueItemId, never by an index the
 * screen may have moved since: the snapshot the call was made against is passed in.
 */
final class ScreenCommands {
    static final int VOLUME_STEP = 5;
    static final double SEEK_STEP_S = CarControls.SEEK_STEP_MS / 1000.0;

    private ScreenCommands() {}

    static JSONObject playWhenReady(String device, boolean play) {
        return transport(device, play ? "play" : "pause");
    }

    static JSONObject stop(String device) {
        return transport(device, "stop");
    }

    /**
     * Play on: the screen loads {@code contentId} as one item ({@code how} "play") or a list ("queue").
     * One text item goes as its canonical id (a talk as {@code talk:<series>/<conf>/<n>}, so the screen
     * gets the video: spec 7.7); any other id, a text container too, goes as it is.
     */
    static JSONObject load(String device, String how, String contentId, boolean shuffle) {
        JSONObject o = with(base(device, "load"), "queue".equals(how) ? "queue" : "play", TextIds.leafCanonical(contentId));
        return shuffle ? with(o, "shuffle", true) : o;
    }

    /**
     * SimpleBasePlayer turns every seek-like call into (target index, position, the
     * command that asked). The command says what was meant; the index is only used to
     * pick the queue entry for a jump, from the ids as they were shown.
     *
     * @param ids     the queue ids in the order the controller showed them
     * @param current the index of the item shown as playing
     * @return null when the call asks for nothing (a jump to an entry that is gone)
     */
    static JSONObject seek(String device, List<String> ids, int current, int index, long positionMs, int command) {
        switch (command) {
            case Player.COMMAND_SEEK_TO_NEXT:
            case Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM:
                return transport(device, "skipNext");
            case Player.COMMAND_SEEK_TO_PREVIOUS:
                // Media3 has already chosen, as every player does: more than 3 s in (or
                // nothing before), "previous" restarts the item, which arrives as the
                // current index. The same on the phone, the car and here.
                if (index == current) return transport(device, "seekAbs", 0);
                return transport(device, "skipPrev");
            case Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM:
                return transport(device, "skipPrev");
            case Player.COMMAND_SEEK_BACK:
                return transport(device, "seekRel", -SEEK_STEP_S);
            case Player.COMMAND_SEEK_FORWARD:
                return transport(device, "seekRel", SEEK_STEP_S);
            case Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM:
                return transport(device, "seekAbs", seconds(positionMs));
            default:
                if (index == current) return transport(device, "seekAbs", seconds(positionMs));
                if (index < 0 || index >= ids.size()) return null;
                return with(queue(device, "jump"), "queueItemId", ids.get(index));
        }
    }

    /** Removing every entry is a clear; otherwise one remove per entry, by id. */
    static List<JSONObject> remove(String device, List<String> ids, int fromIndex, int toIndex) {
        List<JSONObject> out = new ArrayList<>();
        int from = Math.max(0, fromIndex), to = Math.min(ids.size(), toIndex);
        if (from >= to) return out;
        if (from == 0 && to == ids.size()) {
            out.add(queue(device, "clear"));
            return out;
        }
        for (int i = from; i < to; i++) out.add(with(queue(device, "remove"), "queueItemId", ids.get(i)));
        return out;
    }

    /** The whole new order, by id, the way Media3 describes a move. */
    static JSONObject move(String device, List<String> ids, int fromIndex, int toIndex, int newIndex) {
        List<String> order = new ArrayList<>(ids);
        int from = Math.max(0, fromIndex), to = Math.min(order.size(), toIndex);
        if (from >= to) return null;
        List<String> moved = new ArrayList<>(order.subList(from, to));
        order.subList(from, to).clear();
        order.addAll(Math.max(0, Math.min(order.size(), newIndex)), moved);
        return with(queue(device, "reorder"), "items", new JSONArray(order));
    }

    /** The queue ids of a snapshot, in its order (what a controller shows for it). */
    static List<String> ids(ScreenSnapshot snap) {
        List<String> out = new ArrayList<>();
        for (ScreenSnapshot.Entry e : snap.entries) out.add(e.queueItemId);
        return out;
    }

    static JSONObject shuffle(String device, boolean enabled) {
        return with(base(device, "shuffle"), "enabled", enabled);
    }

    static JSONObject repeat(String device, int mode) {
        String word = mode == Player.REPEAT_MODE_ONE ? "one" : mode == Player.REPEAT_MODE_ALL ? "all" : "off";
        return with(base(device, "repeat"), "mode", word);
    }

    /** Playback speed on the screen: {@code transport} action {@code rate}, 0.5 to 2.0 in steps of 0.05. */
    static JSONObject rate(String device, float value) {
        return transport(device, "rate", Math.max(0.5, Math.min(2.0, Math.round(value * 20) / 20.0)));
    }

    static JSONObject volume(String device, int level) {
        return with(base(device, "volume"), "level", Math.max(0, Math.min(100, level)));
    }

    /** Media3's repeat mode for the screen's word. */
    static int repeatMode(String word) {
        if ("one".equals(word)) return Player.REPEAT_MODE_ONE;
        if ("all".equals(word)) return Player.REPEAT_MODE_ALL;
        return Player.REPEAT_MODE_OFF;
    }

    /** The player state Media3 shows for the screen's state word. */
    static int playbackState(ScreenSnapshot snap) {
        if (!snap.online() || snap.entries.isEmpty()) return Player.STATE_IDLE;
        switch (snap.state) {
            case "playing": case "paused": case "ready": return Player.STATE_READY;
            case "loading": case "buffering": case "stalled": return Player.STATE_BUFFERING;
            case "ended": return Player.STATE_ENDED;
            default: return Player.STATE_IDLE;
        }
    }

    /** Whether the screen means to be playing: what the play/pause button reflects. */
    static boolean playWhenReady(ScreenSnapshot snap) {
        if (!snap.online()) return false;
        switch (snap.state) {
            case "playing": case "loading": case "buffering": case "stalled": return true;
            default: return false;
        }
    }

    /** Which control a command was for ("play", "seek", "item", "volume", "queue"), so its reply can acknowledge that control's intent; "" for others. */
    static String controlOf(JSONObject request) {
        if (request == null) return "";
        String command = request.optString("command", "");
        switch (command) {
            case "volume": return "volume";
            case "queue": return "jump".equals(request.optString("queueOp", "")) ? "item" : "queue";
            case "transport": {
                String action = request.optString("action", "");
                if ("play".equals(action) || "pause".equals(action)) return "play";
                if ("seekAbs".equals(action) || "seekRel".equals(action)) return "seek";
                if ("skipNext".equals(action) || "skipPrev".equals(action)) return "item";
                if ("rate".equals(action)) return "speed";
                return "";
            }
            default: return "";
        }
    }

    /** Whether a command's reply says the screen took it (the backend answers 200 when the screen has acked it). */
    static boolean acked(JSONObject reply) { return reply != null && reply.optBoolean("ok", false) && reply.optInt("status", 0) == 200; }

    private static JSONObject transport(String device, String action) {
        return with(base(device, "transport"), "action", action);
    }

    private static JSONObject transport(String device, String action, double value) {
        try {
            return transport(device, action).put("value", value);
        } catch (JSONException finite) {
            throw new IllegalArgumentException(finite);
        }
    }

    private static JSONObject queue(String device, String op) {
        // queueOp, not op: op is the port's key, and a queue op there would replace it.
        return with(base(device, "queue"), "queueOp", op);
    }

    private static JSONObject base(String device, String command) {
        try {
            return new JSONObject().put("op", "screen-command").put("device", device).put("command", command);
        } catch (JSONException never) {
            throw new IllegalStateException(never);
        }
    }

    private static JSONObject with(JSONObject o, String key, Object value) {
        try {
            return o.put(key, value);
        } catch (JSONException finite) {
            throw new IllegalArgumentException(finite);
        }
    }

    private static double seconds(long ms) {
        return Math.max(0, ms) / 1000.0;
    }
}
