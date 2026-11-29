package net.kckern.daylight.cap.onetap;

import android.content.Context;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.net.Uri;

import net.kckern.daylight.api.SurfaceKeys;
import net.kckern.daylight.cap.onetap.ActionCatalog.Action;
import net.kckern.daylight.core.UnsupportedException;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Publishes actions to the launcher and writes the tile cache. Thin: every decision is
 * in SurfacePlan. A device with no shortcut service or no preferences is left alone.
 */
final class AndroidSurfaces implements SurfaceSink {
    private final Context context;

    AndroidSurfaces(Context context) { this.context = context; }

    private ShortcutManager manager() { return context.getSystemService(ShortcutManager.class); }

    @Override public int maxShortcuts() {
        ShortcutManager m = manager();
        return m == null ? 0 : Math.min(4, m.getMaxShortcutCountPerActivity());
    }

    @Override public void publish(List<Action> shortcuts, SurfacePlan.Linker linker, Map<String, String> tileCache) {
        SharedPreferences prefs = context.getSharedPreferences(SurfaceKeys.PREFS, Context.MODE_PRIVATE);
        if (prefs != null) {
            SharedPreferences.Editor edit = prefs.edit();
            for (Map.Entry<String, String> e : tileCache.entrySet()) edit.putString(e.getKey(), e.getValue());
            edit.apply();
        }
        ShortcutManager m = manager();
        if (m == null) return;
        List<ShortcutInfo> infos = new ArrayList<>();
        for (Action a : shortcuts) infos.add(info(a, linker.uri(a)));
        m.setDynamicShortcuts(infos);
    }

    @Override public boolean canPin() {
        ShortcutManager m = manager();
        return m != null && m.isRequestPinShortcutSupported();
    }

    /** The shell half's receiver of a pin confirmation (not exported). By name: the payload cannot reference it. */
    static final String PIN_RESULT_RECEIVER = "net.kckern.daylight.cap.onetap.shell.PinResultReceiver";
    /** The extra that carries the request's token (PinResultReceiver.EXTRA_TOKEN). */
    static final String EXTRA_TOKEN = "token";

    @Override public void pin(Action action, String uri, String confirmToken) {
        IntentSender confirm = null;
        if (confirmToken != null) {
            // Sent by the system once the owner has pinned the shortcut. Immutable: nothing
            // can be added to it; the receiver is not exported; the token is single-use.
            Intent result = new Intent().setClassName(context, PIN_RESULT_RECEIVER).putExtra(EXTRA_TOKEN, confirmToken);
            confirm = PendingIntent.getBroadcast(context, confirmToken.hashCode(), result,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT).getIntentSender();
        }
        pinWithCallback(action, uri, confirm);
    }

    @Override public void pinFromSetup(Action action, String uri, String requestId) {
        // The phone setup's private receiver lives in the widgets shell.
        Intent result = new Intent("net.kckern.daylight.SETUP_SHORTCUT_PIN_CONFIRMED")
                .setClassName(context, "net.kckern.daylight.cap.widgets.shell.ButtonWidgetProvider")
                .setData(Uri.parse("daylight-widget://shortcut/" + requestId));
        IntentSender confirm = PendingIntent.getBroadcast(context, 0, result,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT).getIntentSender();
        pinWithCallback(action, uri, confirm);
    }

    private void pinWithCallback(Action action, String uri, IntentSender confirm) {
        ShortcutManager m = manager();
        if (m == null || !m.isRequestPinShortcutSupported()) {
            throw new UnsupportedException("this launcher does not pin shortcuts");
        }
        // A game removed and downloaded again: its old pinned shortcut was disabled at the removal.
        try { m.enableShortcuts(java.util.Collections.singletonList(SurfacePlan.pinId(action))); } catch (RuntimeException none) { /* not held */ }
        if (!m.requestPinShortcut(info(action, uri, SurfacePlan.pinId(action)), confirm)) {
            throw new UnsupportedException("the launcher refused the pin request");
        }
    }

    @Override public List<String> pinnedIds() {
        List<String> out = new ArrayList<>();
        ShortcutManager m = manager();
        if (m == null) return out;
        for (ShortcutInfo s : m.getPinnedShortcuts()) out.add(s.getId());
        return out;
    }

    @Override public void refreshPinned(SurfacePlan.Pins pins, SurfacePlan.Linker linker) {
        ShortcutManager m = manager();
        if (m == null) return;
        List<ShortcutInfo> infos = new ArrayList<>();
        for (Map.Entry<String, Action> e : pins.update.entrySet()) infos.add(info(e.getValue(), linker.uri(e.getValue()), e.getKey()));
        if (!pins.unrecorded.isEmpty()) {
            // A pinned media shortcut the app did not record keeps the label the launcher
            // shows and is rewritten under the current key, so a tap reaches the app and is
            // told the shortcut was not saved, instead of being refused as a stale link.
            for (ShortcutInfo held : m.getPinnedShortcuts()) {
                String actionId = pins.unrecorded.get(held.getId());
                if (actionId == null) continue;
                CharSequence shown = held.getShortLabel();
                String label = shown == null || shown.length() == 0 ? "Media" : shown.toString();
                Action placeholder = new Action(actionId, label, "play", ActionCatalog.Kind.MEDIA, "");
                infos.add(info(placeholder, linker.uri(placeholder), held.getId()));
            }
        }
        if (!pins.update.isEmpty()) {
            // A shortcut disabled when its action left (a removed game) comes back with it.
            try { m.enableShortcuts(new ArrayList<>(pins.update.keySet())); } catch (RuntimeException launcher) { /* left as it was */ }
        }
        if (!infos.isEmpty()) m.updateShortcuts(infos);
        if (!pins.disable.isEmpty()) m.disableShortcuts(pins.disable, "This action is no longer set up");
    }

    /**
     * Where downloaded games go (roms/<system>/ under it). Up to Android 10, this app's own
     * external files folder. From Android 11 no other app may read that folder, RetroArch
     * included, so the games go to Download/Daylight, in shared storage, where this app
     * creates and deletes its own files without a permission and RetroArch (targetSdk 28,
     * storage granted) reads them.
     */
    @Override public java.io.File gameFilesDir() {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            return new File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS), "Daylight");
        }
        return context.getExternalFilesDir(null);
    }

    /** The RetroArch build installed here, in RetroArchGame.PACKAGES order; null when none is. */
    private String retroArch() { return installedOf(RetroArchGame.PACKAGES); }

    /**
     * By the package manager, not resolveActivity: on a Samsung phone resolveActivity answered
     * for an explicit RetroArch component that was not installed.
     */
    @Override public String installedOf(List<String> packages) {
        for (String pkg : packages) {
            try {
                context.getPackageManager().getPackageInfo(pkg, 0);
                return pkg;
            } catch (android.content.pm.PackageManager.NameNotFoundException absent) { /* the next */ }
        }
        return null;
    }

    @Override public List<String> abis() { return java.util.Arrays.asList(android.os.Build.SUPPORTED_ABIS); }

    @Override public File cacheDir() { return context.getCacheDir(); }

    /** The whole display, system bars included: RetroArch draws full screen. */
    @Override public int[] screenSize() {
        android.view.WindowManager wm = (android.view.WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
        if (wm == null) return null;
        android.util.DisplayMetrics m = new android.util.DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(m);
        return m.widthPixels > 0 && m.heightPixels > 0 ? new int[] { m.widthPixels, m.heightPixels } : null;
    }

    @Override public void launch(Action game) {
        if (retroArch() == null) {
            throw new UnsupportedException("RetroArch (" + String.join(" or ", RetroArchGame.PACKAGES) + ") is not installed");
        }
        context.startActivity(gameIntent(game).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    /** The shell half's game launcher (not exported). By name: the payload cannot reference it. */
    static final String GAME_LAUNCHER = "net.kckern.daylight.cap.onetap.shell.GameLaunchActivity";

    /**
     * The shell's GameLaunchActivity with RetroArch's extras: it ends another game's RetroArch
     * in the background (RetroArch cannot swap games in one process) and starts this one,
     * with no window of its own. Its extras come from the configured line or the downloaded game.
     */
    private Intent gameIntent(Action game) {
        // A downloaded game's ROM is checked to be inside this app's own roms folder.
        RetroArchGame g = RetroArchGame.forAction(game.value, gameFilesDir());
        String pkg = retroArch();
        Intent intent = new Intent(Intent.ACTION_MAIN).setClassName(context, GAME_LAUNCHER);
        for (Map.Entry<String, String> e : g.extras(pkg == null ? RetroArchGame.PACKAGE : pkg).entrySet()) intent.putExtra(e.getKey(), e.getValue());
        return intent;
    }

    private ShortcutInfo info(Action a, String uri) { return info(a, uri, a.id); }

    private ShortcutInfo info(Action a, String uri, String shortcutId) {
        // A VIEW of a daylight:// link, limited to this package: it resolves to the link activity.
        // A game goes to RetroArch directly.
        Intent intent = a.kind == ActionCatalog.Kind.GAME ? gameIntent(a)
                : new Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(context.getPackageName());
        return new ShortcutInfo.Builder(context, shortcutId)
                .setShortLabel(a.label)
                .setLongLabel(a.label)
                .setIcon(shortcutIcon(a))
                .setIntent(intent)
                .build();
    }

    /**
     * A game's box art: boxart/<action id>.jpg, .png or .webp in the games folder, where the
     * Games tab saves a downloaded game's cover (gameFilesDir), else in this app's external
     * files folder (Android/data/<package>/files/boxart/), where adb puts a configured game's.
     * Neither needs a storage permission. Null when there is none, or it does not decode.
     */
    private Bitmap boxArt(Action a) {
        File games = gameFilesDir();
        File[] dirs = { games == null ? null : new File(games, "boxart"), context.getExternalFilesDir("boxart") };
        for (File dir : dirs) {
            if (dir == null) continue;
            for (String ext : new String[] { ".jpg", ".png", ".webp" }) {
                File f = new File(dir, a.id + ext);
                if (f.isFile()) {
                    Bitmap b = BitmapFactory.decodeFile(f.getPath());
                    if (b != null) return b;
                }
            }
        }
        return null;
    }

    /**
     * The art whole, as tall as the launcher's safe zone allows plus a little (the mask
     * trims only the corners), on its own average colour so the sides do not read as bars.
     */
    private static Bitmap artIcon(Bitmap art, int size) {
        Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        Bitmap one = Bitmap.createScaledBitmap(art, 1, 1, true);
        canvas.drawColor(one.getPixel(0, 0) | 0xFF000000);
        int h = Math.round(size * 0.86f);
        int w = Math.round(h * (art.getWidth() / (float) art.getHeight()));
        if (w > size) { w = size; h = Math.round(w * (art.getHeight() / (float) art.getWidth())); }
        int left = (size - w) / 2, top = (size - h) / 2;
        canvas.drawBitmap(art, null, new Rect(left, top, left + w, top + h), new Paint(Paint.FILTER_BITMAP_FLAG));
        return bitmap;
    }

    private Icon shortcutIcon(Action action) {
        // Leave room for launcher masks. Tiles use the original monochrome drawable.
        int size = Math.max(108, manager().getIconMaxWidth());
        if (action.kind == ActionCatalog.Kind.GAME) {
            Bitmap art = boxArt(action);
            if (art != null) return Icon.createWithAdaptiveBitmap(artIcon(art, size));
        }
        Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        // A colour per kind of action (journal, meal, health), all deepened to sit beside the app's green.
        canvas.drawColor(ActionTint.of(action.icon));
        Drawable glyph = context.getDrawable(iconResource(action.icon));
        int inset = size / 4;
        glyph.setBounds(inset, inset, size - inset, size - inset);
        glyph.draw(canvas);
        return Icon.createWithAdaptiveBitmap(bitmap);
    }

    /** Drawables ship in this capability's shell half as ic_action_<name>. */
    private int iconResource(String name) {
        int id = context.getResources().getIdentifier("ic_action_" + name, "drawable", context.getPackageName());
        if (id == 0) id = context.getResources().getIdentifier("ic_action_open", "drawable", context.getPackageName());
        return id == 0 ? android.R.drawable.ic_menu_view : id;
    }
}
