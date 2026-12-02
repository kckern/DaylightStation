package net.kckern.daylight.cap.webviewhost;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * What to do with a hardware key before the WebView sees it. Pure Java: key codes are
 * the android.view.KeyEvent.KEYCODE_* values, copied so no Android class is needed.
 */
final class KeyRouter {
    static final int BACK = 4, VOLUME_UP = 24, VOLUME_DOWN = 25, VOLUME_MUTE = 164;

    /**
     * RELOAD reloads the page in front (Back in reload mode). KEY_ACTION is a key named in
     * webview.keyActions, on its first press; the action is in Decision.action.
     */
    enum Kind { PASS, CONSUME, PAGE_KEY, BACK_EVENT, RELOAD, HISTORY, KEY_ACTION }

    /** What a key in webview.keyActions may do. start: load the start URL, as Fully's loadStartUrl. */
    static final String[] KEY_ACTIONS = { "start" };

    static final class Decision {
        final Kind kind;
        final String code;
        final String action;
        Decision(Kind kind, String code, String action) { this.kind = kind; this.code = code; this.action = action; }
    }

    private static final Map<Integer, String> NAMES = new HashMap<>();
    static {
        NAMES.put(BACK, "Back");
        NAMES.put(VOLUME_UP, "VolumeUp");
        NAMES.put(VOLUME_DOWN, "VolumeDown");
        NAMES.put(VOLUME_MUTE, "VolumeMute");
        NAMES.put(82, "Menu");
        NAMES.put(84, "Search");
        NAMES.put(85, "MediaPlayPause");
        NAMES.put(86, "MediaStop");
        NAMES.put(87, "MediaNext");
        NAMES.put(88, "MediaPrevious");
        NAMES.put(89, "MediaRewind");
        NAMES.put(90, "MediaFastForward");
        NAMES.put(126, "MediaPlay");
        NAMES.put(127, "MediaPause");
        NAMES.put(27, "Camera");
        NAMES.put(91, "MicMute");
    }

    private KeyRouter() { }

    static String name(int keyCode) {
        String n = NAMES.get(keyCode);
        return n != null ? n : "Key" + keyCode;
    }

    static Set<String> parseIntercept(String csv) {
        if (csv == null) return Collections.emptySet();
        Set<String> out = new HashSet<>();
        for (String part : csv.split(",")) if (!part.trim().isEmpty()) out.add(part.trim());
        return out;
    }

    /**
     * webview.keyActions: "Name=action" pairs, comma-separated, for example
     * "MediaRewind=start". A name is one of the names above or "Key" and a key code; a
     * key code that has a name is stored under that name, so Key89 is MediaRewind.
     * Back is not allowed (webview.backButton decides it). Throws on anything else, so the
     * setting's rule can refuse it whole.
     */
    static Map<String, String> parseKeyActions(String csv) {
        Map<String, String> out = new HashMap<>();
        if (csv == null) return out;
        for (String part : csv.split(",")) {
            String p = part.trim();
            if (p.isEmpty()) continue;
            int eq = p.indexOf('=');
            if (eq <= 0) throw new IllegalArgumentException("'" + p + "' is not Name=action");
            String key = p.substring(0, eq).trim(), action = p.substring(eq + 1).trim();
            // A key code that has a name is the named key: Key89 is MediaRewind, Key4 is Back.
            if (key.matches("Key[0-9]{1,4}")) key = name(Integer.parseInt(key.substring(3)));
            if (!knownName(key)) throw new IllegalArgumentException("'" + key + "' is not a key name");
            if ("Back".equals(key)) throw new IllegalArgumentException("Back is set by webview.backButton");
            if (!java.util.Arrays.asList(KEY_ACTIONS).contains(action)) {
                throw new IllegalArgumentException("'" + action + "' is not one of " + java.util.Arrays.toString(KEY_ACTIONS));
            }
            out.put(key, action);
        }
        return out;
    }

    /** As parseKeyActions, but a list that does not parse does nothing. The setting's rule keeps one from being stored. */
    static Map<String, String> parseKeyActionsOrEmpty(String csv) {
        try { return parseKeyActions(csv); } catch (IllegalArgumentException e) { return Collections.emptyMap(); }
    }

    /** Null when webview.keyActions would parse, otherwise why not. */
    static String keyActionsProblem(Object value) {
        if (!(value instanceof String)) return "must be a string";
        try { parseKeyActions((String) value); return null; } catch (IllegalArgumentException e) { return e.getMessage(); }
    }

    private static boolean knownName(String name) {
        return NAMES.containsValue(name) || name.matches("Key[0-9]{1,4}");
    }

    /** What webview.backButton may be. The setting is declared with this list, so no other value is stored. */
    /**
     * "history" is for a device that is not a kiosk (the phone): Back steps back through
     * the page history and, at its start, puts the app behind the previous one.
     */
    static final String[] BACK_MODES = { "page", "reload", "ignore", "history" };

    static boolean validBackMode(String mode) {
        return java.util.Arrays.asList(BACK_MODES).contains(mode);
    }

    static Decision route(int keyCode, boolean down, String backMode, Set<String> intercept) {
        return route(keyCode, down, 0, backMode, intercept, Collections.emptyMap());
    }

    /**
     * A key in keyActions acts once, on its first press (repeat 0); its repeats and its
     * release are kept from the WebView and the system, so Rewind does not also seek a
     * video on the page. keyActions wins over interceptKeys for the same key.
     */
    static Decision route(int keyCode, boolean down, int repeat, String backMode, Set<String> intercept,
                          Map<String, String> keyActions) {
        if (keyCode == BACK) {
            if ("ignore".equals(backMode) || down) return new Decision(Kind.CONSUME, "Back", down ? "down" : "up");
            if ("history".equals(backMode)) return new Decision(Kind.HISTORY, "Back", "up");
            return new Decision("reload".equals(backMode) ? Kind.RELOAD : Kind.BACK_EVENT, "Back", "up");
        }
        String name = name(keyCode);
        String act = keyActions.get(name);
        if (act != null) {
            return down && repeat == 0 ? new Decision(Kind.KEY_ACTION, name, act)
                    : new Decision(Kind.CONSUME, name, down ? "down" : "up");
        }
        if (intercept.contains(name)) return new Decision(Kind.PAGE_KEY, name, down ? "down" : "up");
        return new Decision(Kind.PASS, name, down ? "down" : "up");
    }
}
