package net.kckern.daylight.shellkit;

import android.content.Context;
import android.content.res.ColorStateList;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * One list of top-level destinations, drawn as M3's navigation bar at the bottom of a phone
 * (COMPACT) and as a navigation rail down the start edge from MEDIUM up. Each destination is an
 * icon and its name; the selected one is ink with a soft indicator behind its icon, the others
 * muted (no accent: the accent is for primary actions and progress).
 *
 * <p>TalkBack reads "Play, tab 1 of 5, selected" ({@link #spoken}). Each destination is tagged
 * for UiTelemetry as {@code <prefix><name in lower case>} ("home.nav.play").
 */
public final class AdaptiveNav {
    /** A destination: the caller's key for it, its name and its 24 dp icon. */
    public static final class Destination {
        public final int key;
        public final String name;
        public final int icon;
        public Destination(int key, String name, int icon) { this.key = key; this.name = name; this.icon = icon; }
    }

    private final Context context;
    private final DaylightTheme t;
    private final boolean rail;
    private final String telemetryPrefix;
    private final LinearLayout view;

    public AdaptiveNav(Context context, DaylightTheme theme, WindowClass windowClass, String telemetryPrefix) {
        this.context = context;
        t = theme;
        rail = windowClass.rail();
        this.telemetryPrefix = telemetryPrefix;
        view = new LinearLayout(context);
        view.setOrientation(rail ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        view.setBackgroundColor(t.surfaceContainer);
        if (rail) {
            view.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.TOP);
            view.setPadding(0, dp(Space.XL + Space.S), 0, dp(Space.L));
        }
    }

    /** The bar or the rail; the caller places it (bottom of the page, or start of a row). */
    public LinearLayout view() { return view; }

    /** A rail (true) or a bottom bar. */
    public boolean rail() { return rail; }

    /** The rail's width in pixels (0 for a bar). */
    public int railWidthPx() { return rail ? dp(WindowClass.RAIL_DP) : 0; }

    /** Draws {@code destinations} with {@code selectedKey} selected; a tap calls {@code chosen}. */
    public void show(List<Destination> destinations, int selectedKey, Consumer<Destination> chosen) {
        view.removeAllViews();
        int n = destinations.size();
        for (int i = 0; i < n; i++) {
            Destination d = destinations.get(i);
            boolean selected = d.key == selectedKey;
            LinearLayout item = new LinearLayout(context);
            item.setOrientation(LinearLayout.VERTICAL);
            item.setGravity(Gravity.CENTER);
            item.setPadding(0, dp(rail ? Space.XS : Space.M), 0, dp(rail ? Space.S : Space.L));
            FrameLayout indicator = new FrameLayout(context);
            if (selected) indicator.setBackground(DaylightTheme.round(t.surfaceVariant, dp(16)));
            ImageView icon = new ImageView(context);
            icon.setImageResource(d.icon);
            icon.setImageTintList(ColorStateList.valueOf(selected ? t.ink : t.inkMuted));
            indicator.addView(icon, new FrameLayout.LayoutParams(dp(24), dp(24), Gravity.CENTER));
            item.addView(indicator, new LinearLayout.LayoutParams(dp(rail ? 56 : 64), dp(32)));
            TextView name = t.text(context, d.name, DaylightTheme.Type.LABEL, selected ? t.ink : t.inkMuted, selected);
            name.setGravity(Gravity.CENTER);
            name.setMaxLines(1);
            name.setPadding(0, dp(Space.XS), 0, 0);
            item.addView(name);
            item.setBackground(t.pressable(rail ? DaylightTheme.round(0x00000000, dp(16)) : null));
            item.setContentDescription(spoken(d.name, i, n, selected));
            item.setSelected(selected);
            item.setOnClickListener(v -> chosen.accept(d));
            UiTelemetry.tag(item, telemetryPrefix + d.name.toLowerCase(Locale.ROOT));
            if (rail) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(WindowClass.RAIL_DP - Space.S), LinearLayout.LayoutParams.WRAP_CONTENT);
                lp.bottomMargin = dp(Space.XS);
                view.addView(item, lp);
            } else {
                view.addView(item, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            }
        }
    }

    /** What TalkBack says for a destination: "Play, tab 1 of 5, selected". {@code index} from 0. */
    public static String spoken(String name, int index, int count, boolean selected) {
        return name + ", tab " + (index + 1) + " of " + count + (selected ? ", selected" : "");
    }

    private int dp(int v) { return Math.round(v * context.getResources().getDisplayMetrics().density); }
}
