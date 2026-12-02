package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.Replies;
import net.kckern.daylight.core.backend.Http;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * The phone as a remote for a screen's session: which screens there are, what one is
 * playing, and one command to it. The routes are the ones the Media web app's Remote
 * uses (__docs/reference/media/media-app-technical.md §4), so a command from the phone
 * reaches the screen the same way and is attributed the same way ("Paused by Phone").
 *
 * The screen owns its session. Nothing here keeps a copy of it: every answer is what
 * the backend said just now, with its status, so the installed player shows the truth
 * (a screen that is off, a command the screen did not confirm) rather than a guess.
 *
 * A path is built only from a fixed route and a device id that matches ID; a command
 * kind or a queue op outside the fixed lists is refused before anything is sent.
 */
final class ScreenRemote {
    /** A device id as the household registry spells them: office-tv, livingroom-tv. */
    static final Pattern ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");
    /** A browser acting as a screen (/screen/adhoc): its persistent browser identity. */
    static final Pattern BROWSER = Pattern.compile("browser:[A-Za-z0-9_-]{4,64}");
    /** A browser screen is listed while it has reported in within this long (it announces every minute). */
    static final long BROWSER_FRESH_MS = 2 * 60_000;
    private static final Pattern TRANSPORT = Pattern.compile("play|pause|stop|seekAbs|seekRel|skipNext|skipPrev|rate");
    private static final Pattern QUEUE_OP = Pattern.compile("jump|remove|clear|reorder");
    private static final Pattern REPEAT = Pattern.compile("off|one|all");
    private static final Pattern INPUT = Pattern.compile("navigate|select|escape");
    private static final Pattern DIRECTION = Pattern.compile("up|down|left|right");

    private final Http http;
    private final Function<String, String> url;
    private final Supplier<String> name;
    private final Supplier<String> commandIds;

    private final java.util.function.LongSupplier clock;

    ScreenRemote(Http http, Function<String, String> url, Supplier<String> name) {
        this(http, url, name, () -> UUID.randomUUID().toString());
    }

    ScreenRemote(Http http, Function<String, String> url, Supplier<String> name, Supplier<String> commandIds) {
        this(http, url, name, commandIds, System::currentTimeMillis);
    }

    ScreenRemote(Http http, Function<String, String> url, Supplier<String> name, Supplier<String> commandIds,
                 java.util.function.LongSupplier clock) {
        this.http = http;
        this.url = url;
        this.name = name;
        this.commandIds = commandIds;
        this.clock = clock;
    }

    /**
     * The screens a session can be controlled on: the registry's devices with content
     * control or a fleet flag, the same rule as the web fleet (fleet/useDevices.js).
     * Only the id, the name and the type leave here; the registry also holds hosts and auth refs.
     */
    JSONObject screens() throws Exception {
        Http.Reply r = http.get(url.apply("/api/v1/device/config"));
        if (!r.ok()) throw new MediaApi.Refused("device config", r.status);
        JSONObject devices = new JSONObject(r.body).optJSONObject("devices");
        JSONArray items = new JSONArray();
        if (devices != null) {
            for (Iterator<String> it = devices.keys(); it.hasNext(); ) {
                String id = it.next();
                JSONObject cfg = devices.optJSONObject(id);
                if (cfg == null || !ID.matcher(id).matches()) continue;
                boolean surface = cfg.opt("content_control") instanceof JSONObject || cfg.optBoolean("fleet", false);
                if (!surface) continue;
                String label = cfg.optString("name", "");
                // The registry's device type (shield-tv, speaker, android-tablet) picks the picker's icon.
                String type = cfg.optString("type", "");
                items.put(new JSONObject().put("id", id).put("name", label.isEmpty() ? id : label)
                        .put("type", type.matches("[a-z0-9-]{1,32}") ? type : ""));
            }
        }
        addLiveBrowsers(items);
        return Replies.ok().put("items", items);
    }

    /**
     * The screen list without this device itself: a phone that is a Play-on target for the
     * web (its own inbox) is never offered to itself, as a target or as a remote.
     */
    static JSONObject without(JSONObject reply, String... self) throws Exception {
        JSONArray items = reply.optJSONArray("items"), kept = new JSONArray();
        java.util.Set<String> mine = new java.util.HashSet<>(java.util.Arrays.asList(self));
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject s = items.optJSONObject(i);
            if (s != null && !mine.contains(s.optString("id"))) kept.put(s);
        }
        return reply.put("items", kept);
    }

    /**
     * Browsers open as a screen right now (/screen/adhoc, e.g. Charades on a laptop),
     * from the household screen list: a browser screen seen within BROWSER_FRESH_MS, or
     * reported online. Type "browser". When the list cannot be read the configured
     * screens still answer.
     */
    private void addLiveBrowsers(JSONArray items) {
        try {
            Http.Reply r = http.get(url.apply("/api/v1/media/screens"));
            if (!r.ok()) return;
            JSONArray screens = new JSONObject(r.body).optJSONArray("screens");
            long now = clock.getAsLong();
            for (int i = 0; screens != null && i < screens.length(); i++) {
                JSONObject sc = screens.optJSONObject(i);
                if (sc == null) continue;
                String id = sc.optString("id", "");
                if (!BROWSER.matcher(id).matches()) continue;
                boolean live = sc.optBoolean("online", false) || recent(sc.optString("lastSeen", ""), now);
                if (!live) continue;
                String label = sc.optString("name", "").trim();
                items.put(new JSONObject().put("id", id).put("name", label.isEmpty() ? "Browser" : label).put("type", "browser"));
            }
        } catch (Exception listUnavailable) {
            // The configured screens are still the answer.
        }
    }

    private static boolean recent(String iso, long now) {
        if (iso == null || iso.isEmpty()) return false;
        try {
            long at = java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli();
            return now - at <= BROWSER_FRESH_MS && at - now <= BROWSER_FRESH_MS;
        } catch (Exception notIso) {
            return false;
        }
    }

    /**
     * What the screen is doing now. status is the backend's: 200 with a snapshot, 204
     * idle, 503 off (the last snapshot it sent, and when), 404 not heard from since the
     * backend started.
     */
    JSONObject session(String device) throws Exception {
        Http.Reply r = http.get(url.apply(base(device)));
        JSONObject reply = Replies.ok().put("status", r.status);
        if (r.status == 200) {
            reply.put("snapshot", artwork(new JSONObject(r.body)));
        } else if (r.status == 503 && parse(r.body).optBoolean("offline", false)) {
            JSONObject off = parse(r.body);
            if (off.optJSONObject("lastKnown") != null) reply.put("snapshot", artwork(off.getJSONObject("lastKnown")));
            reply.put("lastSeenAt", off.optString("lastSeenAt", ""));
        } else if (r.status >= 500) {
            // The backend failed (or its sessions are not set up: a 503 without "offline").
            // Not the screen being off: the installed player keeps its last answer for a while.
            reply.put("status", 500);
        } else if (r.status != 204 && r.status != 404) {
            throw new MediaApi.Refused("device session", r.status);
        }
        return reply;
    }

    /**
     * One command. The backend answers when the screen has acked it (200), or says it
     * is off or a duplicate (409), or that the screen refused or did not answer in 5 s
     * (502). Each is handed back with the backend's code, never retried here: a retry
     * would be a second command.
     */
    JSONObject command(JSONObject request) throws Exception {
        String device = request.optString("device", "");
        String kind = request.optString("command", "");
        String commandId = commandIds.get();
        JSONObject body = new JSONObject().put("commandId", commandId);
        String path;
        boolean put = false;
        if (kind.equals("load")) return load(device, request, commandId);
        switch (kind) {
            case "transport": {
                String action = request.optString("action", "");
                if (!TRANSPORT.matcher(action).matches()) throw new IllegalArgumentException("transport action");
                body.put("action", action);
                if (action.startsWith("seek")) body.put("value", finite(request, "value"));
                // Playback speed: 0.5 to 2.0 in steps of 0.05 (the screen's own range); anything else is a bug here, not a request.
                if (action.equals("rate")) {
                    double rate = finite(request, "value");
                    if (rate < 0.5 || rate > 2.0 || Math.abs(rate * 20 - Math.round(rate * 20)) > 1e-6) throw new IllegalArgumentException("rate");
                    body.put("value", rate);
                }
                path = "/transport";
                body.put("origin", origin());
                break;
            }
            case "queue": {
                // queueOp, not op: op is the port's own key ("screen-command").
                String op = request.optString("queueOp", "");
                if (!QUEUE_OP.matcher(op).matches()) throw new IllegalArgumentException("queue op");
                if (op.equals("jump") || op.equals("remove")) {
                    String item = request.optString("queueItemId", "");
                    if (item.isEmpty() || item.length() > 128) throw new IllegalArgumentException("queueItemId");
                    body.put("queueItemId", item);
                } else if (op.equals("reorder")) {
                    // The whole new order by queueItemId: the router takes ids, not indices.
                    JSONArray order = request.getJSONArray("items");
                    JSONArray ids = new JSONArray();
                    for (int i = 0; i < order.length(); i++) {
                        String id = order.getString(i);
                        if (id.isEmpty() || id.length() > 128) throw new IllegalArgumentException("queueItemId");
                        ids.put(id);
                    }
                    if (ids.length() == 0 || ids.length() > 500) throw new IllegalArgumentException("items");
                    body.put("items", ids);
                }
                path = "/queue/" + op;
                body.put("origin", origin());
                break;
            }
            case "shuffle":
                body.put("enabled", request.getBoolean("enabled"));
                path = "/shuffle";
                put = true;
                break;
            case "repeat": {
                String mode = request.optString("mode", "");
                if (!REPEAT.matcher(mode).matches()) throw new IllegalArgumentException("repeat mode");
                body.put("mode", mode);
                path = "/repeat";
                put = true;
                break;
            }
            case "volume": {
                int level = request.getInt("level");
                if (level < 0 || level > 100) throw new IllegalArgumentException("volume level");
                body.put("level", level);
                path = "/volume";
                put = true;
                break;
            }
            case "input": {
                // A D-pad press for a screen-framework screen: up, down, left, right, OK, Back.
                String action = request.optString("action", "");
                if (!INPUT.matcher(action).matches()) throw new IllegalArgumentException("input action");
                body.put("action", action);
                if (action.equals("navigate")) {
                    String direction = request.optString("direction", "");
                    if (!DIRECTION.matcher(direction).matches()) throw new IllegalArgumentException("direction");
                    body.put("direction", direction);
                }
                body.put("origin", origin());
                path = "/input";
                break;
            }
            default:
                throw new IllegalArgumentException("command");
        }
        String target = url.apply((kind.equals("input") ? "/api/v1/device/" + checked(device) : base(device)) + path);
        Http.Reply r;
        try {
            r = put ? http.putJson(target, body.toString()) : http.postJson(target, body.toString());
        } catch (java.net.SocketTimeoutException sentNoAnswer) {
            // Written and not answered in time: the screen may still do it. Said so, not retried.
            return Replies.ok().put("status", 0).put("commandId", commandId).put("accepted", false)
                    .put("code", "no_answer").put("error", "");
        }
        JSONObject answer = parse(r.body);
        JSONObject reply = Replies.ok().put("status", r.status).put("commandId", commandId).put("accepted", r.ok());
        if (!r.ok()) {
            reply.put("code", answer.optString("code", ""));
            reply.put("error", capped(answer.optString("error", "")));
            words(answer, reply);
        }
        return reply;
    }

    /** A content id the load route takes: a source, a colon, then the source's own id. */
    static final Pattern CONTENT = Pattern.compile("[a-z][a-z0-9_-]{0,31}:[^\\s?&#]{1,200}");

    /**
     * Starts something on a screen, as the web's Play on does: GET /device/<id>/load with
     * play (one item) or queue (a list), never both. A Media press is not replayed later
     * behind the person's back, so the backend's deferred retry is turned off. Waking a
     * screen can take a while; no answer in time is said, not retried.
     */
    private JSONObject load(String device, JSONObject request, String commandId) throws Exception {
        String play = request.optString("play", ""), queue = request.optString("queue", "");
        if (play.isEmpty() == queue.isEmpty()) throw new IllegalArgumentException("play or queue");
        String content = play.isEmpty() ? queue : play;
        if (!CONTENT.matcher(content).matches()) throw new IllegalArgumentException("content");
        StringBuilder q = new StringBuilder(play.isEmpty() ? "queue=" : "play=")
                .append(java.net.URLEncoder.encode(content, "UTF-8"))
                .append("&dispatchId=").append(java.net.URLEncoder.encode(commandId, "UTF-8"))
                .append("&deferredRetry=0");
        if (request.optBoolean("shuffle", false)) q.append("&shuffle=1");
        Http.Reply r;
        try {
            r = http.get(url.apply("/api/v1/device/" + checked(device) + "/load?" + q));
        } catch (java.net.SocketTimeoutException sentNoAnswer) {
            return Replies.ok().put("status", 0).put("commandId", commandId).put("accepted", false)
                    .put("code", "no_answer").put("error", "");
        }
        JSONObject answer = parse(r.body);
        boolean ok = r.ok() && answer.optBoolean("ok", true);
        JSONObject reply = Replies.ok().put("status", r.status).put("commandId", commandId).put("accepted", ok);
        if (!ok) {
            reply.put("code", answer.optString("code", answer.optString("failedStep", "")));
            reply.put("error", capped(answer.optString("error", "")));
            words(answer, reply);
        }
        return reply;
    }

    /**
     * The backend's own words on a refusal: its {@code message} and, for a load, the {@code refusal} code
     * ("UNSUPPORTED" says why in a sentence; a hub speaker's refused load names its reason). Strings only,
     * capped, so a body never puts anything else on the reply.
     */
    static void words(JSONObject answer, JSONObject reply) throws Exception {
        for (String key : new String[] {"message", "refusal"}) {
            Object v = answer.opt(key);
            if (v instanceof String && !((String) v).isEmpty()) reply.put(key, capped((String) v));
        }
    }

    /** Longest backend string carried on a reply. */
    static final int WORDS_MAX = 200;

    static String capped(String s) {
        return s == null ? "" : s.length() > WORDS_MAX ? s.substring(0, WORDS_MAX) : s;
    }

    /**
     * A snapshot's thumbnails are backend paths ("/api/v1/display/…"). They become URLs on
     * the backend's own origin here; any other value is dropped, so the installed player
     * never loads an image from somewhere a snapshot named.
     */
    private JSONObject artwork(JSONObject snapshot) throws Exception {
        absolute(snapshot.optJSONObject("currentItem"));
        JSONObject queue = snapshot.optJSONObject("queue");
        JSONArray items = queue == null ? null : queue.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) absolute(items.optJSONObject(i));
        return snapshot;
    }

    private void absolute(JSONObject item) throws Exception {
        if (item == null || !item.has("thumbnail")) return;
        String thumb = item.optString("thumbnail", "");
        if (thumb.startsWith("/") && !thumb.startsWith("//")) item.put("thumbnail", url.apply(thumb));
        else item.remove("thumbnail");
    }

    private JSONObject origin() throws Exception {
        JSONObject origin = new JSONObject().put("kind", "device");
        String label = name.get();
        if (label != null && !label.isEmpty() && label.length() <= 80) origin.put("name", label);
        return origin;
    }

    private static String base(String device) {
        return "/api/v1/device/" + checked(device) + "/session";
    }

    /** The device as a path segment: a fleet id, or a browser screen's id with its colon encoded. */
    private static String checked(String device) {
        if (device != null && BROWSER.matcher(device).matches()) return device.replace(":", "%3A");
        if (device == null || !ID.matcher(device).matches()) throw new IllegalArgumentException("device");
        return device;
    }

    private static double finite(JSONObject request, String key) {
        double value = request.optDouble(key, Double.NaN);
        if (Double.isNaN(value) || Double.isInfinite(value)) throw new IllegalArgumentException(key);
        return value;
    }

    private static JSONObject parse(String body) {
        try { return new JSONObject(body); } catch (Exception notJson) { return new JSONObject(); }
    }
}
