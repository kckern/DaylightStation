package net.kckern.daylight.cap.quickinput.shell;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.util.Log;

import net.kckern.daylight.api.PayloadPort;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Publishes the screens as Android Sharing Shortcuts (Direct Share), and notes which was used so the
 * most used ranks first. The framework's ShortcutManager is used (the app has no androidx.core); a
 * long-lived shortcut (API 30) stays offered after the app is closed. The labels are the screens' own
 * names. See DirectShare for the rules and ShareActivity for what a tap does.
 */
public final class DirectSharePublisher {
    private DirectSharePublisher() { }

    private static final String TAG = "DirectShare";
    private static final String PREFS = "direct-share";

    /** Publishes {@code targets} (This phone and the screens) as the share sheet's top row. Quiet on any failure. */
    static void publish(Context context, List<ShareActivity.Target> targets) {
        try {
            ShortcutManager manager = context.getSystemService(ShortcutManager.class);
            if (manager == null || Build.VERSION.SDK_INT < 26) return;
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            List<DirectShare.Entry> entries = DirectShare.shortcuts(targets, DirectShare.parse(prefs.getString("used", "")), DirectShare.CAP);
            List<ShortcutInfo> infos = new ArrayList<>();
            Set<String> categories = new HashSet<>();
            categories.add(DirectShare.CATEGORY);
            for (DirectShare.Entry e : entries) {
                Intent open = new Intent(Intent.ACTION_SEND).setType("text/plain")
                        .setClassName(context, ShareActivity.class.getName());
                ShortcutInfo.Builder b = new ShortcutInfo.Builder(context, e.id)
                        .setShortLabel(e.label).setLongLabel(e.label)
                        .setIcon(Icon.createWithResource(context, iconOf(e.type)))
                        .setIntent(open)
                        .setCategories(categories)
                        .setRank(e.rank);
                if (Build.VERSION.SDK_INT >= 30) b.setLongLived(true);
                infos.add(b.build());
            }
            manager.setDynamicShortcuts(infos);
            Log.i(TAG, "published " + infos.size() + " share shortcuts");
        } catch (RuntimeException failed) {
            Log.w(TAG, "publishing failed: " + failed.getClass().getSimpleName());
        }
    }

    /** A share went to {@code targetId}: it ranks first from now, and the system is told it was used. */
    static void used(Context context, String targetId) {
        try {
            String id = DirectShare.ID_PREFIX + targetId;
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            Map<String, Long> now = DirectShare.touch(DirectShare.parse(prefs.getString("used", "")), id, System.currentTimeMillis());
            prefs.edit().putString("used", DirectShare.toJson(now)).apply();
            ShortcutManager manager = context.getSystemService(ShortcutManager.class);
            if (manager != null) manager.reportShortcutUsed(id);
        } catch (RuntimeException failed) {
            Log.w(TAG, "noting use failed: " + failed.getClass().getSimpleName());
        }
    }

    /** Asks the payload for where shares may go (it answers from its cache offline) and publishes them. Off the main thread. */
    public static void refreshAsync(Context context) {
        final Context app = context.getApplicationContext();
        Thread t = new Thread(() -> {
            try {
                // A cold start loads the payload and binds the account first: wait for it, as the share sheet does.
                String owner = null;
                long until = System.currentTimeMillis() + 30_000;
                while (owner == null && System.currentTimeMillis() < until) {
                    owner = CaptureScope.current();
                    if (owner == null) Thread.sleep(500);
                }
                if (owner == null) return;
                String answer = PayloadPort.named(MemoFiles.PORT).call(new JSONObject().put("op", "share-destinations").put("owner", owner).toString(), 6000);
                publish(app, ShareActivity.destinations(answer));
            } catch (Exception notNow) {
                Log.i(TAG, "not refreshed now: " + notNow.getClass().getSimpleName());
            }
        }, "Daylight-direct-share");
        t.setDaemon(true);
        t.start();
    }

    private static int iconOf(String key) {
        switch (key) {
            case "phone": return R.drawable.ic_share_phone;
            case "tablet": return R.drawable.ic_share_tablet;
            default: return R.drawable.ic_share_tv;
        }
    }
}
