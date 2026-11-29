package net.kckern.daylight.cap.widgets.shell;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Outline;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import net.kckern.daylight.shellkit.AdaptiveSheet;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.DaylightTheme.Radius;
import net.kckern.daylight.shellkit.DaylightTheme.Type;

import java.util.function.Consumer;

/**
 * A sheet in the app's own look, instead of the system's plain dialog: a cover with a title,
 * switch rows, and rounded buttons. Built from parts so a screen only says what the sheet
 * holds; drawn by shell-kit's AdaptiveSheet, so its form follows the window.
 */
final class Sheet {
    enum Style { PRIMARY, TONAL, DANGER }

    private final Activity activity;
    private final DaylightTheme t;
    private final AdaptiveSheet sheet;
    private final LinearLayout body;

    /**
     * Material 3 by window width (shell-kit {@link AdaptiveSheet}): a phone gets a bottom sheet
     * the width of the screen; a medium window a bottom sheet no wider than 640 dp, centred; an
     * expanded window (840 dp and up, a tablet in landscape) a centred dialog, because a sheet
     * pinned to the bottom of a wide screen leaves its choices far from where the owner looks.
     * The sheet sits on the page color, so a step's white card stands out on it.
     */
    Sheet(Activity activity) {
        this.activity = activity;
        t = DaylightTheme.of(activity);
        sheet = new AdaptiveSheet(activity, t.background);
        body = sheet.body();
        int side = dp(sheet.dialogForm() ? Space.XL : 20);
        body.setPadding(side, 0, side, dp(sheet.dialogForm() ? Space.L : Space.S));
    }

    private int dp(int value) {
        return PlaylistPicker.dp(activity, value);
    }

    /** A cover, a title and a line under it. The cover loads in the background. */
    Sheet header(String id, String art, String title, String subtitle) {
        LinearLayout row = new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        FrameLayout frame = new FrameLayout(activity);
        ImageView cover = new ImageView(activity);
        cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        cover.setBackgroundColor(t.tile);
        frame.addView(cover, new FrameLayout.LayoutParams(-1, -1));
        TextView note = PlaylistPicker.glyph(activity, "♪", 26, DaylightTheme.withAlpha(t.primary, 0x88));
        note.setGravity(Gravity.CENTER);
        frame.addView(note, new FrameLayout.LayoutParams(-1, -1));
        float radius = t.radius(Radius.SMALL);
        frame.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radius);
            }
        });
        frame.setClipToOutline(true);
        row.addView(frame, new LinearLayout.LayoutParams(dp(72), dp(72)));
        LinearLayout text = new LinearLayout(activity);
        text.setOrientation(LinearLayout.VERTICAL);
        text.setPadding(dp(16), 0, 0, 0);
        TextView heading = PlaylistPicker.text(activity, title, Type.HEADLINE, t.ink, true);
        heading.setMaxLines(2);
        heading.setEllipsize(android.text.TextUtils.TruncateAt.END);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true); // API 28; the phone floor is 26
        text.addView(heading);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView sub = PlaylistPicker.text(activity, subtitle, Type.LABEL, t.primary, false);
            text.addView(sub);
        }
        row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(-1, -2);
        rowParams.bottomMargin = dp(8);
        body.addView(row, rowParams);
        PlaylistPicker.bindCover(cover, note, id, art);
        return this;
    }

    /** A plain heading, for a sheet with no cover. */
    Sheet heading(String title, String subtitle) {
        TextView heading = PlaylistPicker.text(activity, title, Type.HEADLINE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true); // API 28; the phone floor is 26
        body.addView(heading);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView sub = PlaylistPicker.text(activity, subtitle, Type.LABEL, t.inkMuted, false);
            sub.setPadding(0, dp(4), 0, dp(4));
            body.addView(sub);
        }
        return this;
    }

    /** A numbered step on a white card. */
    Sheet step(int number, String text) {
        LinearLayout card = new LinearLayout(activity);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setPadding(dp(14), dp(12), dp(14), dp(12));
        card.setBackground(t.round(t.surface, Radius.MEDIUM));
        TextView badge = PlaylistPicker.text(activity, String.valueOf(number), Type.LABEL, t.onPrimary, true);
        badge.setGravity(Gravity.CENTER);
        badge.setBackground(DaylightTheme.round(t.primary, dp(14)));
        card.addView(badge, new LinearLayout.LayoutParams(dp(28), dp(28)));
        TextView words = PlaylistPicker.text(activity, text, Type.BODY, t.ink, false);
        words.setPadding(dp(14), 0, 0, 0);
        card.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(8);
        body.addView(card, params);
        return this;
    }

    /** A line of explanation. */
    Sheet note(String text) {
        if (text == null || text.isEmpty()) return this;
        TextView view = PlaylistPicker.text(activity, text, Type.LABEL, t.inkMuted, false);
        view.setPadding(0, dp(4), 0, dp(4));
        body.addView(view);
        return this;
    }

    /** A labelled on/off row: a flat row (rule 3) with a standard switch at its end (D11). */
    Sheet toggle(String label, String hint, boolean on, Consumer<Boolean> changed) {
        LinearLayout row = new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(56));
        row.setPadding(0, dp(8), 0, dp(8));
        row.setBackground(t.pressable(null));
        LinearLayout text = new LinearLayout(activity);
        text.setOrientation(LinearLayout.VERTICAL);
        text.addView(PlaylistPicker.text(activity, label, Type.BODY, t.ink, true));
        if (hint != null && !hint.isEmpty()) {
            TextView h = PlaylistPicker.text(activity, hint, Type.CAPTION, t.inkMuted, false);
            text.addView(h);
        }
        row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
        android.widget.Switch toggle = Toggle.create(activity, on, label);
        toggle.setOnCheckedChangeListener((b, checked) -> changed.accept(checked));
        row.addView(toggle);
        row.setOnClickListener(v -> toggle.toggle());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(4);
        body.addView(row, params);
        return this;
    }

    Sheet button(String label, Style style, Runnable action) {
        TextView button = PlaylistPicker.text(activity, label, Type.BODY, t.onPrimary, true);
        button.setGravity(Gravity.CENTER);
        int fill;
        if (style == Style.PRIMARY) {
            fill = t.primary;
        } else if (style == Style.TONAL) {
            fill = t.surfaceVariant;
            button.setTextColor(t.ink);
        } else {
            fill = Color.TRANSPARENT;
            button.setTextColor(t.danger);
        }
        // A rectangle, not a pill: pills are for choice chips only (rule 2).
        button.setBackground(t.pressable(t.round(fill, Radius.SMALL)));
        button.setOnClickListener(v -> {
            sheet.dismiss();
            action.run();
        });
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(52));
        params.topMargin = dp(10);
        body.addView(button, params);
        return this;
    }

    /** Runs when the sheet goes away, however it goes. */
    Sheet onDismiss(Runnable action) {
        sheet.onDismiss(action);
        return this;
    }

    void show() {
        sheet.show();
    }
}
