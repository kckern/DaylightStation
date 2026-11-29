package net.kckern.daylight.shellkit;

import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.TextView;

import net.kckern.daylight.shellkit.DaylightTheme.Radius;
import net.kckern.daylight.shellkit.DaylightTheme.Type;

/**
 * Material 3's buttons in the app theme, for the native screens: one filled button for a
 * screen's primary action, text buttons for secondary ones, and quiet links for what is not
 * the point of the screen (__docs/reference/android/design-system.md). Colors and type come
 * from {@link DaylightTheme}, so they follow dark mode and a device's overrides. Each reads as
 * a button to TalkBack.
 */
public final class Buttons {
    private Buttons() { }

    /** A filled button's height (M3 allows 40; the capture screens' primary is a larger target). */
    public static final int FILLED_DP = 52;
    /** A text button's and a link's height: the 48 dp touch target. */
    public static final int TEXT_DP = 48;
    /** A disabled control's opacity (M3: 38 %). */
    public static final float DISABLED_ALPHA = 0.38f;

    /** The screen's one primary action: filled in the accent, an 8 dp-ish rectangle (Radius.SMALL), not a pill. */
    public static TextView filled(Context context, String label) {
        DaylightTheme t = DaylightTheme.of(context);
        TextView button = t.text(context, label, Type.BODY, t.onPrimary, true);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(Space.px(context, FILLED_DP));
        button.setPadding(Space.px(context, Space.XL), 0, Space.px(context, Space.XL), 0);
        button.setBackground(t.pressable(t.round(t.primary, Radius.SMALL)));
        return asButton(button);
    }

    /** A secondary action as words with no fill or frame (Retry, Replace): ink, never the accent. */
    public static TextView text(Context context, String label) {
        DaylightTheme t = DaylightTheme.of(context);
        TextView button = t.text(context, label, Type.LABEL, t.ink, true);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(Space.px(context, TEXT_DP));
        button.setPadding(Space.px(context, Space.M), 0, Space.px(context, Space.M), 0);
        button.setBackground(t.pressable(null));
        return asButton(button);
    }

    /** Quiet words for what is not the point of the screen (Discard draft, Open Health): muted ink. */
    public static TextView quiet(Context context, String label) {
        DaylightTheme t = DaylightTheme.of(context);
        TextView link = t.text(context, label, Type.LABEL, t.inkMuted, true);
        link.setGravity(Gravity.CENTER);
        link.setMinHeight(Space.px(context, TEXT_DP));
        link.setPadding(Space.px(context, Space.L), 0, Space.px(context, Space.L), 0);
        link.setBackground(t.pressable(null));
        return asButton(link);
    }

    /** Enables or disables {@code button}, and shows which (a disabled one is drawn at 38 %). */
    public static void enable(View button, boolean enabled) {
        button.setEnabled(enabled);
        button.setAlpha(enabled ? 1f : DISABLED_ALPHA);
    }

    private static TextView asButton(TextView view) {
        view.setClickable(true);
        view.setFocusable(true);
        view.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(android.widget.Button.class.getName());
            }
        });
        return view;
    }
}
