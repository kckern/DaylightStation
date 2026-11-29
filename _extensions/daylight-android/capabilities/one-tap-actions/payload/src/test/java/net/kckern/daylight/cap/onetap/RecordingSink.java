package net.kckern.daylight.cap.onetap;

import net.kckern.daylight.cap.onetap.ActionCatalog.Action;
import net.kckern.daylight.core.UnsupportedException;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** The launcher and the surface cache, as far as the capability uses them. */
final class RecordingSink implements SurfaceSink {
    final List<String> published = new ArrayList<>();
    final List<String> publishedUris = new ArrayList<>();
    Map<String, String> cache;
    String pinned;
    boolean pinSupported = true;
    int publishes;
    RuntimeException failure;

    @Override public int maxShortcuts() { return 4; }

    @Override public void publish(List<Action> shortcuts, SurfacePlan.Linker linker, Map<String, String> tileCache) {
        if (failure != null) throw failure;
        publishes++;
        published.clear();
        publishedUris.clear();
        for (Action a : shortcuts) { published.add(a.id); publishedUris.add(linker.uri(a)); }
        cache = tileCache;
    }

    final List<String> refreshed = new ArrayList<>();
    final List<String> disabled = new ArrayList<>();
    /** Unrecorded pinned media shortcuts, kept under the current key. */
    final List<String> kept = new ArrayList<>();
    /** The shortcut ids the launcher holds as pinned. */
    List<String> pinnedIds = new ArrayList<>();

    @Override public List<String> pinnedIds() { return pinnedIds; }

    @Override public void refreshPinned(SurfacePlan.Pins pins, SurfacePlan.Linker linker) {
        refreshed.clear();
        disabled.clear();
        for (Map.Entry<String, Action> e : pins.update.entrySet()) refreshed.add(e.getKey() + " " + linker.uri(e.getValue()));
        disabled.addAll(pins.disable);
        kept.clear();
        kept.addAll(pins.unrecorded.keySet());
    }

    boolean refuse;
    /** Where downloaded games go; null as on a device without external storage. */
    java.io.File filesDir;
    final List<String> launched = new ArrayList<>();

    @Override public java.io.File gameFilesDir() { return filesDir; }

    java.util.List<String> abis = new java.util.ArrayList<>();
    java.util.Set<String> installed = new java.util.HashSet<>();
    java.io.File appCache;

    @Override public java.util.List<String> abis() { return abis; }

    @Override public String installedOf(java.util.List<String> packages) {
        for (String p : packages) if (installed.contains(p)) return p;
        return null;
    }

    @Override public java.io.File cacheDir() { return appCache; }

    @Override public void launch(Action game) {
        RetroArchGame g = RetroArchGame.forAction(game.value, filesDir);
        launched.add(game.id + " " + g.extras().get("ROM"));
    }

    @Override public boolean canPin() { return pinSupported; }

    /** The confirmation token of the last request; null for a pin of a configured action. */
    String token;
    String setupRequestId;

    @Override public void pinFromSetup(Action action, String uri, String requestId) {
        pin(action, uri, null);
        setupRequestId = requestId;
    }

    @Override public void pin(Action action, String uri, String confirmToken) {
        token = confirmToken;
        if (!pinSupported) throw new UnsupportedException("this launcher does not pin shortcuts");
        if (refuse) throw new UnsupportedException("the launcher refused the pin request");
        pinned = action.id + " " + uri;
        pinnedIds.add(SurfacePlan.pinId(action));
    }
}
