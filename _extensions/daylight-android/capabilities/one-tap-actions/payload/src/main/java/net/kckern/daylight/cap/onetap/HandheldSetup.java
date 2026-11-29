package net.kckern.daylight.cap.onetap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * One runner's part of home's handheld setup (GET /api/v1/emulator/handheld): the app
 * builds it offers, one per CPU type, and the settings the device writes into the runner's
 * config. Pure; anything malformed is left out rather than trusted.
 */
final class HandheldSetup {
    static final String PATH = "/api/v1/emulator/handheld";

    static final class App {
        final String packageName;
        final String abi;
        final String version;
        /** A path on home (/api/v1/emulator/handheld/files/...). */
        final String path;
        final long bytes;
        /** Lower-case hex; "" when home did not give one. */
        final String sha256;

        App(String packageName, String abi, String version, String path, long bytes, String sha256) {
            this.packageName = packageName;
            this.abi = abi;
            this.version = version;
            this.path = path;
            this.bytes = bytes;
            this.sha256 = sha256;
        }
    }

    private static final Pattern PACKAGE = Pattern.compile("[a-z][a-z0-9_]*(\\.[a-z0-9_]+)+");
    private static final Pattern FILE_PATH = Pattern.compile("/api/v1/emulator/handheld/files/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+");
    private static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");

    private static final Pattern PRESENTATION = Pattern.compile("/api/v1/emulator/handheld/presentation/[A-Za-z0-9_-]+");

    final List<App> apps;
    final Map<String, String> settings;
    /** Home's presentation for the runner (bezels, shaders, overrides), a path on home; "" for none. */
    final String presentationPath;

    private HandheldSetup(List<App> apps, Map<String, String> settings, String presentationPath) {
        this.apps = Collections.unmodifiableList(apps);
        this.settings = Collections.unmodifiableMap(settings);
        this.presentationPath = presentationPath;
    }

    static final HandheldSetup NONE = new HandheldSetup(new ArrayList<App>(), new LinkedHashMap<String, String>(), "");

    /**
     * The runner's setup from home's answer. Only an app of one of {@code packages} (the
     * runner's own builds) is kept, so home cannot have the device install something else.
     */
    static HandheldSetup parse(String body, EmulatorRunner runner) {
        JSONArray runners;
        try { runners = new JSONObject(body).optJSONArray("runners"); }
        catch (org.json.JSONException notJson) { return NONE; }
        for (int i = 0; runners != null && i < runners.length(); i++) {
            JSONObject r = runners.optJSONObject(i);
            if (r == null || !runner.id().equals(r.optString("id"))) continue;
            List<App> apps = new ArrayList<>();
            JSONArray a = r.optJSONArray("apps");
            for (int j = 0; a != null && j < a.length(); j++) {
                JSONObject o = a.optJSONObject(j);
                if (o == null) continue;
                String pkg = o.optString("package");
                String path = o.optString("url");
                String sha = o.optString("sha256").toLowerCase(java.util.Locale.ROOT);
                if (!PACKAGE.matcher(pkg).matches() || !runner.packages().contains(pkg)) continue;
                if (!FILE_PATH.matcher(path).matches()) continue;
                apps.add(new App(pkg, o.optString("abi"), o.optString("version"), path, o.optLong("bytes", -1),
                        SHA.matcher(sha).matches() ? sha : ""));
            }
            Map<String, String> settings = new LinkedHashMap<>();
            JSONObject s = r.optJSONObject("settings");
            if (s != null) {
                for (java.util.Iterator<String> keys = s.keys(); keys.hasNext(); ) {
                    String key = keys.next();
                    Object v = s.opt(key);
                    if (v instanceof String || v instanceof Number || v instanceof Boolean) settings.put(key, String.valueOf(v));
                }
            }
            String pres = r.optString("presentationUrl");
            return new HandheldSetup(apps, settings, PRESENTATION.matcher(pres).matches() ? pres : "");
        }
        return NONE;
    }

    /** The app for this device: the first of its CPU types (most preferred first) that home offers; null for none. */
    App appFor(List<String> deviceAbis) {
        for (String abi : deviceAbis) {
            for (App a : apps) if (a.abi.equals(abi)) return a;
        }
        return null;
    }
}
