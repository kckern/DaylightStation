package net.kckern.daylight.cap.onetap;

import net.kckern.daylight.core.backend.Http;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Copies home's presentation for the emulator (bezels that double as touch controls,
 * shaders, per-core overrides, controller maps; GET /api/v1/emulator/handheld/presentation/
 * <runner>?w=&h=) into the device's own folder, so the phone and the game tablet read one
 * source and nothing is edited on a device.
 *
 * Text files (.cfg, .glslp, .opt, .glsl) hold {root} where this folder goes; each core's
 * override (config/<Core>/<Core>.cfg) gets that core's viewport for this screen, computed by
 * home from the console's bezel opening. A file is fetched again only when home's digest or
 * its viewport changed (kept in .daylight-presentation.json), and a file home no longer
 * lists is deleted. Every download is checked against home's SHA-256.
 */
final class PresentationSync {
    static final String STATE_FILE = ".daylight-presentation.json";
    static final long MAX_FILE_BYTES = 16L * 1024 * 1024;

    private static final Pattern SEGMENT = Pattern.compile("[A-Za-z0-9_+()-][A-Za-z0-9 _.+()-]{0,79}");
    private static final Pattern FILE_URL = Pattern.compile("/api/v1/emulator/handheld/presentation/[A-Za-z0-9_-]+/file\\?path=[A-Za-z0-9%._~+()-]+");
    private static final Pattern CORE_CFG = Pattern.compile("config/([^/]+)/\\1\\.cfg");
    private static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");
    private static final String[] VIEWPORT_KEYS = { "custom_viewport_x", "custom_viewport_y", "custom_viewport_width", "custom_viewport_height" };

    interface Io {
        String url(String path);
        Http http();
        GameFetch fetch();
        void note(String message);
    }

    private PresentationSync() { }

    /** The path when every segment is safe; null otherwise. Pure. */
    static String safePath(String rel) {
        if (rel == null || rel.isEmpty() || rel.length() > 400) return null;
        for (String s : rel.split("/", -1)) {
            if (!SEGMENT.matcher(s).matches() || s.contains("..")) return null;
        }
        return rel;
    }

    static boolean isText(String path) {
        return path.endsWith(".cfg") || path.endsWith(".glslp") || path.endsWith(".opt") || path.endsWith(".glsl");
    }

    /** The core a path is the override of (config/<Core>/<Core>.cfg); null for any other file. Pure. */
    static String coreOf(String path) {
        Matcher m = CORE_CFG.matcher(path);
        return m.matches() ? m.group(1) : null;
    }

    /** The viewport lines for one core: integers only. Pure. */
    static String viewportLines(JSONObject vp) {
        if (vp == null) return "";
        StringBuilder out = new StringBuilder();
        for (String k : VIEWPORT_KEYS) {
            if (!vp.has(k)) return "";
            long v = vp.optLong(k, Long.MIN_VALUE);
            if (v == Long.MIN_VALUE || Math.abs(v) > 100_000) return "";
            out.append(k).append(" = \"").append(v).append("\"\n");
        }
        return out.toString();
    }

    /** {root} replaced, and the core's viewport lines in place of any it had. Pure. */
    static String render(String text, String root, String viewport) {
        String out = text.replace("{root}", root);
        if (viewport.isEmpty()) return out;
        StringBuilder kept = new StringBuilder();
        for (String line : out.split("\n", -1)) {
            boolean vpLine = false;
            for (String k : VIEWPORT_KEYS) vpLine |= line.trim().startsWith(k + " ") || line.trim().startsWith(k + "=");
            if (!vpLine) kept.append(line).append('\n');
        }
        String body = kept.toString().replaceAll("\n+$", "\n");
        return body + viewport;
    }

    /**
     * Brings {@code root} in line with home's presentation for a {@code width} x {@code height}
     * screen. Answers the files written; -1 when home has none or did not answer.
     */
    static int sync(Io io, String presentationPath, int width, int height, File root) throws Exception {
        Http.Reply reply = io.http().get(io.url(presentationPath + "?w=" + width + "&h=" + height));
        if (!reply.ok()) return -1;
        JSONObject body = new JSONObject(reply.body);
        JSONArray files = body.optJSONArray("files");
        JSONObject viewports = body.optJSONObject("viewports");
        if (files == null) return -1;
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("no folder");
        String rootPath = root.getCanonicalPath();
        File stateFile = new File(root, STATE_FILE);
        JSONObject state = readState(stateFile);
        JSONObject next = new JSONObject();
        Set<String> listed = new HashSet<>();
        int written = 0;
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.optJSONObject(i);
            if (f == null) continue;
            String path = safePath(f.optString("path"));
            String sha = f.optString("sha256").toLowerCase(java.util.Locale.ROOT);
            String url = f.optString("url");
            if (path == null || !SHA.matcher(sha).matches() || !FILE_URL.matcher(url).matches()) {
                io.note("presentation file skipped: not a safe entry");
                continue;
            }
            File dest = new File(root, path);
            if (!dest.getCanonicalPath().startsWith(rootPath + File.separator)) continue;
            listed.add(path);
            String core = coreOf(path);
            String viewport = core == null || viewports == null ? "" : viewportLines(viewports.optJSONObject(core));
            String key = viewport.isEmpty() ? sha : sha + "|" + viewport.replace('\n', ';');
            if (key.equals(state.optString(path)) && dest.isFile()) {
                next.put(path, key);
                continue;
            }
            File dir = dest.getParentFile();
            if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
            File part = new File(dest.getPath() + ".part");
            try {
                io.fetch().to(io.url(url), part, MAX_FILE_BYTES, null);
                if (!sha.equals(GameShelf.sha256(part))) throw new SecurityException("checksum differs");
                if (isText(path)) {
                    String text = new String(Files.readAllBytes(part.toPath()), StandardCharsets.UTF_8);
                    Files.write(part.toPath(), render(text, rootPath, viewport).getBytes(StandardCharsets.UTF_8));
                }
                dest.delete();
                if (!part.renameTo(dest)) throw new IOException("rename failed");
            } finally {
                part.delete();
            }
            next.put(path, key);
            // Recorded as it lands, so a copy cut short (the app closed) resumes where it stopped.
            state.put(path, key);
            Files.write(stateFile.toPath(), state.toString().getBytes(StandardCharsets.UTF_8));
            written++;
        }
        // What home no longer lists goes.
        for (Iterator<String> it = readState(stateFile).keys(); it.hasNext(); ) {
            String old = it.next();
            if (listed.contains(old) || safePath(old) == null) continue;
            File gone = new File(root, old);
            if (gone.getCanonicalPath().startsWith(rootPath + File.separator) && gone.delete()) written++;
        }
        Files.write(stateFile.toPath(), next.toString().getBytes(StandardCharsets.UTF_8));
        return written;
    }

    private static JSONObject readState(File f) {
        try {
            return f.isFile() ? new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)) : new JSONObject();
        } catch (Exception unreadable) {
            return new JSONObject();
        }
    }
}
