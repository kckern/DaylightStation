package net.kckern.daylight.cap.quickinput;

import net.kckern.daylight.core.Replies;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Where a share from another app may go, merged from what the household offers and what is
 * on right now (task C4). Pure: no Android types, no clock of its own.
 *
 * <ul>
 *   <li>the backend's share targets (a screen with a share route),</li>
 *   <li>the live screens, each with whether it is off (the same session answer the Play on
 *       sheet files under "Off"),</li>
 *   <li>the last list that was fetched (the offline cache), and</li>
 *   <li>the destination used last.</li>
 * </ul>
 *
 * The answer is This phone first, then the share targets that are live screens, then the
 * ones that are off (a share wakes a screen, so an off one can still be chosen). A target
 * missing from the live list is off, never dropped. With no live list, every target is
 * available (nothing says otherwise); with no answer from the backend, the cache; with no
 * cache, the static fallback destination from the device file, so a first-run offline share
 * still queues. Exactly one entry is preselected.
 */
final class ShareDestinations {
    private ShareDestinations() { }

    /** The pseudo-destination for playing on this phone (task C7 gives it a send path). */
    static final String PHONE_ID = "phone";
    static final String PHONE_LABEL = "This phone";
    /** A cached list older than this is not trusted: screens come and go. */
    static final long CACHE_MAX_MS = 7L * 24 * 60 * 60 * 1000;
    /** A cache stamped this far ahead of the clock is still trusted: the clock was set back, the list is not made up. */
    static final long CLOCK_SKEW_MS = 24L * 60 * 60 * 1000;
    /** A queue destination id for a share target: "share-" and the target's id, within Destinations.ID. */
    static final String ID_PREFIX = Destinations.SHARE_PREFIX + "-";
    private static final Pattern TARGET = Pattern.compile("[a-z0-9][a-z0-9-]{0," + (32 - ID_PREFIX.length() - 1) + "}");

    enum Group {
        PHONE("phone"), AVAILABLE("available"), OFF("off");

        final String word;
        Group(String word) { this.word = word; }

        static Group of(String word) {
            for (Group g : values()) if (g.word.equals(word)) return g;
            return null;
        }
    }

    /** One of the backend's share targets (GET /api/v1/share/targets). */
    static final class Target {
        final String id;
        final String label;
        Target(String id, String label) { this.id = id; this.label = label == null ? "" : label; }
    }

    /** A live screen (the media service's screens list) and whether its session says it is off. */
    static final class Screen {
        final String id;
        final String name;
        final String type;
        final boolean off;
        Screen(String id, String name, String type, boolean off) {
            this.id = id;
            this.name = name == null ? "" : name;
            this.type = type == null ? "" : type;
            this.off = off;
        }
    }

    /** One destination of the answer. */
    static final class Dest {
        /** The queue destination id: "phone", "share", or "share-" and the target id. */
        final String id;
        /** The backend's target id ("phone" for This phone). */
        final String target;
        final String label;
        /** The registry's device type, for the icon; "" when unknown. */
        final String type;
        final Group group;
        final boolean preselected;

        Dest(String id, String target, String label, String type, Group group, boolean preselected) {
            this.id = id;
            this.target = target;
            this.label = label;
            this.type = type == null ? "" : type;
            this.group = group;
            this.preselected = preselected;
        }

        Dest withPreselected(boolean on) { return new Dest(id, target, label, type, group, on); }

        JSONObject toJson() throws JSONException {
            return new JSONObject().put("id", id).put("target", target).put("label", label).put("type", type)
                    .put("group", group.word).put("preselected", preselected);
        }
    }

    /** The last list that was fetched, kept for the next time the backend cannot be reached. */
    static final class Cache {
        final long savedAtMs;
        final List<Dest> items;
        /** The destination id the backend named as its default when this was saved; "" when it named none. */
        final String defaultId;

        Cache(long savedAtMs, List<Dest> items) { this(savedAtMs, items, ""); }

        Cache(long savedAtMs, List<Dest> items, String defaultId) {
            this.savedAtMs = savedAtMs;
            this.items = Collections.unmodifiableList(new ArrayList<>(items));
            this.defaultId = defaultId == null ? "" : defaultId;
        }

        JSONObject toJson() throws JSONException {
            JSONArray rows = new JSONArray();
            for (Dest d : items) rows.put(d.toJson());
            JSONObject o = new JSONObject().put("savedAt", savedAtMs).put("items", rows);
            if (!defaultId.isEmpty()) o.put("default", defaultId);
            return o;
        }

        /** Null for anything that is not a cache; a malformed row is skipped, never trusted. */
        static Cache fromJson(String text) {
            try {
                JSONObject o = new JSONObject(text);
                JSONArray rows = o.optJSONArray("items");
                if (rows == null || !o.has("savedAt")) return null;
                List<Dest> out = new ArrayList<>();
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r == null) continue;
                    String id = r.optString("id"), target = r.optString("target", id);
                    Group g = Group.of(r.optString("group"));
                    boolean phone = PHONE_ID.equals(id);
                    if (g == null || (phone ? g != Group.PHONE : g == Group.PHONE)) continue;
                    if (!phone && !Destinations.ID.matcher(id).matches()) continue;
                    String label = r.optString("label", "").trim();
                    out.add(new Dest(id, target, label.isEmpty() ? id : label, r.optString("type"), g, false));
                }
                String def = o.optString("default", "");
                return new Cache(o.optLong("savedAt"), out, Destinations.ID.matcher(def).matches() ? def : "");
            } catch (JSONException notACache) {
                return null;
            }
        }
    }

    /** The merged list and where it came from: "live", "cache" or "fallback". */
    static final class Result {
        final List<Dest> items;
        final String source;
        /** The backend's default destination id (kept with the cache); "" when there is none. */
        final String defaultId;

        Result(List<Dest> items, String source) { this(items, source, ""); }

        Result(List<Dest> items, String source, String defaultId) {
            this.items = Collections.unmodifiableList(items);
            this.source = source;
            this.defaultId = defaultId == null ? "" : defaultId;
        }

        Dest preselected() {
            for (Dest d : items) if (d.preselected) return d;
            return items.get(0);
        }

        int offCount() {
            int n = 0;
            for (Dest d : items) if (d.group == Group.OFF) n++;
            return n;
        }

        /** What is worth keeping for offline: the groups as they are now. */
        Cache toCache(long nowMs) { return new Cache(nowMs, items, defaultId); }

        /** The payload's answer to the share sheet (op share-destinations). */
        JSONObject toAnswer() throws JSONException {
            JSONArray rows = new JSONArray();
            for (Dest d : items) rows.put(d.toJson());
            return Replies.ok().put("destinations", rows).put("source", source).put("offCount", offCount());
        }

        /**
         * The answer as the first version of the share sheet read it (op share-targets): ids
         * and labels of what can be queued, never This phone, available before off.
         */
        JSONObject toLegacy() throws JSONException {
            JSONArray rows = new JSONArray();
            for (Group g : new Group[] { Group.AVAILABLE, Group.OFF }) {
                for (Dest d : items) {
                    if (d.group == g) rows.put(new JSONObject().put("id", d.id).put("label", d.label));
                }
            }
            return Replies.ok().put("targets", rows);
        }
    }

    /** The backend target a live share destination id names ("share-<target>"), or null. */
    static String targetOf(String destinationId) {
        if (destinationId == null || !destinationId.startsWith(ID_PREFIX)) return null;
        String target = destinationId.substring(ID_PREFIX.length());
        return TARGET.matcher(target).matches() ? target : null;
    }

    /** The queue destination id of a backend target, or null when its id cannot be one. */
    static String destinationId(String target) {
        return target != null && TARGET.matcher(target).matches() ? ID_PREFIX + target : null;
    }

    /**
     * @param targets the backend's share targets in its order; null when it could not be asked
     * @param defaultTarget the backend's default target id, or null
     * @param live the live screens; null when the list could not be read
     * @param cache the last fetched list, or null
     * @param last the destination id used last, or null
     * @param fallback the device file's static "share" destination, or null when it has none
     */
    static Result merge(List<Target> targets, String defaultTarget, List<Screen> live, Cache cache, String last,
                        long nowMs, Dest fallback) {
        return merge(targets, defaultTarget, live, cache, last, nowMs, fallback, true);
    }

    /** What the device file's own "Share" line is called: it is the household's default screen, not a screen named Share. */
    static final String FALLBACK_LABEL = "Default screen";

    /**
     * @param phoneOffered whether a LIVE answer from the backend says it can play on a phone (its
     *     {@code phone: true}); false leaves This phone out of a live list (an older server refuses it
     *     after the tap). A cached or offline list keeps This phone either way, as it always did.
     */
    static Result merge(List<Target> targets, String defaultTarget, List<Screen> live, Cache cache, String last,
                        long nowMs, Dest fallback, boolean phoneOffered) {
        Dest phone = new Dest(PHONE_ID, PHONE_ID, PHONE_LABEL, "", Group.PHONE, false);
        List<Dest> items = new ArrayList<>();
        boolean liveAnswer = targets != null;
        if (!liveAnswer || phoneOffered) items.add(phone);
        String source;
        if (targets != null) {
            source = "live";
            List<Dest> available = new ArrayList<>(), off = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (Target t : targets) {
                String id = destinationId(t.id);
                if (id == null || !seen.add(id)) continue;
                Screen screen = null;
                if (live != null) for (Screen s : live) if (s.id.equals(t.id)) { screen = s; break; }
                String label = !t.label.trim().isEmpty() ? t.label.trim()
                        : screen != null && !screen.name.trim().isEmpty() ? screen.name.trim() : t.id;
                boolean isOff = live != null && (screen == null || screen.off);
                Dest d = new Dest(id, t.id, label, screen == null ? "" : screen.type, isOff ? Group.OFF : Group.AVAILABLE, false);
                (isOff ? off : available).add(d);
            }
            List<Dest> named = disambiguate(concat(available, off));
            items.addAll(named);
        } else if (cache != null && cache.savedAtMs - nowMs <= CLOCK_SKEW_MS && nowMs - cache.savedAtMs <= CACHE_MAX_MS) {
            source = "cache";
            List<Dest> available = new ArrayList<>(), off = new ArrayList<>();
            for (Dest d : cache.items) {
                if (d.group == Group.AVAILABLE) available.add(d);
                else if (d.group == Group.OFF) off.add(d);
            }
            items.addAll(available);
            items.addAll(off);
            if (defaultTarget == null && !cache.defaultId.isEmpty()) defaultTarget = cache.defaultId.startsWith(ID_PREFIX)
                    ? cache.defaultId.substring(ID_PREFIX.length()) : null;
        } else {
            source = "fallback";
            if (fallback != null) {
                String said = fallback.label.trim();
                items.add(said.isEmpty() || said.equalsIgnoreCase("share") ? new Dest(fallback.id, fallback.target, FALLBACK_LABEL, fallback.type, fallback.group, false) : fallback);
            }
        }
        if (items.isEmpty()) items.add(phone);   // a live list with nothing else still has something to pick
        String defaultId = defaultTarget == null ? null : destinationId(defaultTarget);
        return new Result(preselect(items, defaultId, last), source, "live".equals(source) && defaultId != null ? defaultId
                : "cache".equals(source) && defaultId != null ? defaultId : "");
    }

    private static List<Dest> concat(List<Dest> a, List<Dest> b) {
        List<Dest> out = new ArrayList<>(a);
        out.addAll(b);
        return out;
    }

    /**
     * Two targets with the same label (ignoring case) are told apart: the device type when each
     * has a different one, else the target's id, in brackets after the label. A unique label is
     * left as it is.
     */
    static List<Dest> disambiguate(List<Dest> items) {
        java.util.Map<String, List<Integer>> byLabel = new java.util.HashMap<>();
        for (int i = 0; i < items.size(); i++) {
            byLabel.computeIfAbsent(items.get(i).label.toLowerCase(java.util.Locale.ROOT), k -> new ArrayList<>()).add(i);
        }
        List<Dest> out = new ArrayList<>(items);
        for (List<Integer> same : byLabel.values()) {
            if (same.size() < 2) continue;
            Set<String> types = new HashSet<>();
            boolean distinct = true;
            for (int i : same) {
                String type = items.get(i).type;
                if (type.isEmpty() || !types.add(type)) distinct = false;
            }
            for (int i : same) {
                Dest d = items.get(i);
                String more = distinct ? d.type : d.target;
                out.set(i, new Dest(d.id, d.target, d.label + " (" + more + ")", d.type, d.group, d.preselected));
            }
        }
        return out;
    }

    /** The remembered one if it can be used, else the default target, else the first available, else This phone. */
    private static List<Dest> preselect(List<Dest> items, String defaultId, String last) {
        int at = -1;
        for (int i = 0; i < items.size() && at < 0; i++) {
            if (last != null && items.get(i).id.equals(last) && items.get(i).group != Group.OFF) at = i;
        }
        for (int i = 0; i < items.size() && at < 0; i++) {
            if (defaultId != null && items.get(i).id.equals(defaultId) && items.get(i).group == Group.AVAILABLE) at = i;
        }
        for (int i = 0; i < items.size() && at < 0; i++) if (items.get(i).group == Group.AVAILABLE) at = i;
        if (at < 0) at = 0;
        List<Dest> out = new ArrayList<>();
        for (int i = 0; i < items.size(); i++) out.add(items.get(i).withPreselected(i == at));
        return out;
    }
}
