package net.kckern.daylight.shellkit;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The one item sheet for every long-press and ⋮ in the phone app (design sweep D17), in
 * place of Android's PopupMenu: a modal sheet ({@link BottomSheet}: a bottom sheet on a phone,
 * a centred dialog on a wide window) that starts with
 * the item itself (its cover or kind glyph, title, by-line and state, such as "Kept
 * automatically · 79 MB" or "34 % · 2 h left"), then {@link ListItem} rows with a 24 dp icon
 * and a label,
 * then, after a divider, the destructive rows in the error colour. The verbs are the
 * caller's (by kind, MediaKind §8); the sheet only lays them out ({@link SheetRows}).
 */
public final class ItemSheet {
    private final Activity activity;
    private final String screen;
    private final BottomSheet sheet;
    private final DaylightTheme t;
    private final List<SheetRows.Row> rows = new ArrayList<>();
    private View header;
    private View extra;

    public static ItemSheet of(Activity a, String screen) { return new ItemSheet(a, screen); }

    private ItemSheet(Activity a, String screen) {
        this.activity = a;
        this.screen = screen;
        sheet = new BottomSheet(a);
        t = sheet.theme();
    }

    /** The item at the top: cover (or the kind's glyph), title, by-line, state. */
    public ItemSheet item(String coverUrl, CoverGlyph.Kind kind, String title, String byline, String state) {
        LinearLayout row = new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPaddingRelative(dp(ListItem.FLAT_INSET_DP), dp(Space.XS), dp(ListItem.FLAT_INSET_DP), dp(Space.M));
        ImageView cover = new ImageView(activity);
        cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        CoverGlyph.behind(cover, t, kind == null ? CoverGlyph.Kind.ALBUM : kind, dp(56), dp(Space.S));
        row.addView(cover, new LinearLayout.LayoutParams(dp(56), dp(56)));
        loadCover(cover, coverUrl);
        LinearLayout words = new LinearLayout(activity);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPaddingRelative(dp(Space.L), 0, 0, 0);
        TextView name = t.text(activity, title == null ? "" : title, DaylightTheme.Type.TITLE, t.ink, true);
        name.setMaxLines(2);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        if (android.os.Build.VERSION.SDK_INT >= 28) name.setAccessibilityHeading(true);   // API 28+; minSdk is 26
        words.addView(name);
        if (byline != null && !byline.isEmpty()) words.addView(line(byline));
        if (state != null && !state.isEmpty()) words.addView(line(state));
        row.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        header = row;
        return this;
    }

    /** A heading with no cover (a sheet about this screen, not an item). */
    public ItemSheet heading(String title, String byline) {
        LinearLayout col = new LinearLayout(activity);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPaddingRelative(dp(ListItem.FLAT_INSET_DP), dp(Space.XS), dp(ListItem.FLAT_INSET_DP), dp(Space.M));
        TextView name = t.text(activity, title, DaylightTheme.Type.TITLE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) name.setAccessibilityHeading(true);   // API 28+; minSdk is 26
        col.addView(name);
        if (byline != null && !byline.isEmpty()) col.addView(line(byline));
        header = col;
        return this;
    }

    /** A view of the caller's under the header, before the rows (Save as playlist's name field). */
    public ItemSheet body(View v) { extra = v; return this; }

    public ItemSheet row(int icon, String label, Runnable run) { return row(icon, label, null, run); }

    public ItemSheet row(int icon, String label, String detail, Runnable run) {
        rows.add(new SheetRows.Row(icon, label, detail, false, run));
        return this;
    }

    /** A destructive row: drawn last, after a divider, in the error colour. */
    public ItemSheet destructive(int icon, String label, Runnable run) {
        rows.add(new SheetRows.Row(icon, label, null, true, run));
        return this;
    }

    public boolean isEmpty() { return rows.isEmpty(); }

    public void show() {
        LinearLayout body = sheet.body();
        // A centred dialog's content sits 24 dp in (M3); a sheet's rows keep their 16 dp.
        int inset = sheet.form() == AdaptiveSheet.Form.DIALOG ? dp(Space.XL - ListItem.FLAT_INSET_DP) : 0;
        body.setPaddingRelative(inset, body.getPaddingTop(), inset, body.getPaddingBottom());
        if (header != null) body.addView(header);
        View rule = divider();
        if (header != null) body.addView(rule);
        if (extra != null) body.addView(extra);
        for (SheetRows.Slot s : SheetRows.layout(rows)) body.addView(s.divider() ? divider() : rowView(s.row));
        event("sheet.open", rows.size());
        sheet.show();
    }

    public void dismiss() { sheet.dismiss(); }

    /** The sheet is on screen (a caller that redraws it with late answers checks this first). */
    public boolean showing() { return sheet.showing(); }

    private View rowView(SheetRows.Row r) {
        int color = r.destructive ? t.danger : t.ink;
        ImageView icon = new ImageView(activity);
        icon.setImageResource(r.icon);
        icon.setImageTintList(ColorStateList.valueOf(r.destructive ? t.danger : t.inkMuted));
        ListItem v = new ListItem(activity, t).leading(icon, 24).headline(r.label);
        t.style(v.headlineView(), DaylightTheme.Type.BODY, color, false);
        if (!r.detail.isEmpty()) v.supporting(r.detail, 2);
        v.describe(r.detail.isEmpty() ? r.label : r.label + ", " + r.detail);
        UiTelemetry.tag(v, "sheet." + r.label.toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z]+", "-"));
        v.setOnClickListener(x -> {
            sheet.dismiss();
            if (r.run != null) r.run.run();
        });
        return v;
    }

    private TextView line(String s) {
        TextView v = t.text(activity, s, DaylightTheme.Type.LABEL, t.inkMuted, false);
        v.setMaxLines(2);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        return v;
    }

    private View divider() {
        View d = new View(activity);
        d.setBackgroundColor(t.outline);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, Math.max(1, dp(1) / 2));
        lp.topMargin = dp(Space.XS);
        lp.bottomMargin = dp(Space.XS);
        d.setLayoutParams(lp);
        return d;
    }

    private void loadCover(ImageView into, String url) {
        if (url == null || url.isEmpty()) return;
        Bitmap hit = PlaylistArtwork.cachedAny(url, 160);
        if (hit != null) { into.setImageBitmap(hit); return; }
        new Thread(() -> {
            Bitmap b = PlaylistArtwork.load(url, 160);
            if (b != null) activity.runOnUiThread(() -> { if (!activity.isDestroyed()) into.setImageBitmap(b); });
        }, "item-sheet-cover").start();
    }

    private void event(String name, int count) {
        try { UiTelemetry.event(screen, name, new JSONObject().put("screen", screen).put("rows", count)); }
        catch (Exception ignored) { }
    }

    private int dp(int v) { return Math.round(v * activity.getResources().getDisplayMetrics().density); }
}
