package net.kckern.daylight.cap.mediaservice.shell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.MenuItem;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DaylightTheme.Radius;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import net.kckern.daylight.shellkit.KeptIndex;
import net.kckern.daylight.shellkit.ListItem;
import net.kckern.daylight.shellkit.MaxWidthFrame;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.UiTelemetry;
import net.kckern.daylight.shellkit.WindowClass;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * On this phone: everything kept, the room it takes ("1.2 GB kept · 4 GB limit · 15 GB free
 * on phone"), over-limit words, items largest first with their size and state (the spec's
 * words), and every action from where it is shown: Retry, Resume, Pause, Manage space, Use
 * mobile data once, Remove; Remove finished; Remove all (confirmed, with the total).
 *
 * <p>Also Android Settings' "Manage space" for this app (android:manageSpaceActivity), the
 * download notification's tap target, and the Play tab's Keep entry (extra "keep": a media id).
 * Not exported: Settings and this app open it.
 */
public final class DownloadsActivity extends Activity {
    static final String EXTRA_KEEP = "keep";
    /** Opens a kept group's Choose… sheet (the Play tab's group ⋮): the group's id, with "chooseKind" and "chooseTitle". */
    static final String EXTRA_CHOOSE = "choose";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService covers = Executors.newSingleThreadExecutor();
    private final Runnable tick = this::fill;
    private DaylightTheme t;
    private LinearLayout column;

    static void open(Context c) {
        c.startActivity(new Intent(c, DownloadsActivity.class).addFlags(c instanceof Activity ? 0 : Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Opened cold (Android Settings' Manage space, the notification): the payload answers
        // every action here, so it is started first.
        net.kckern.daylight.shellkit.ShellStart.ensure(this);
        t = DaylightTheme.of(this);
        setTitle("On this phone");
        if (getActionBar() != null) getActionBar().setDisplayHomeAsUpEnabled(true);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(t.background);
        column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(0, dp(Space.M), 0, dp(Space.XL));
        // One readable column: the window class's margins, no wider than 720 dp, centred.
        scroll.addView(MaxWidthFrame.centred(this, column, WindowClass.READABLE_MAX_DP));
        // The mini player below the list (shell-kit MiniPlayer), as on every browse screen.
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(t.background);
        page.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        mini = net.kckern.daylight.shellkit.MiniPlayer.attach(this, "Downloads");
        page.addView(mini.view(), new LinearLayout.LayoutParams(-1, -2));
        setContentView(page);
        UiTelemetry.event("Downloads", "keep.screen", new JSONObject());
        String keep = getIntent() == null ? null : getIntent().getStringExtra(EXTRA_KEEP);
        if (keep != null && !keep.isEmpty() && saved == null) KeepFlow.start(this, keep, getIntent().getStringExtra("keepTitle"));
        if (saved == null) choose(getIntent());
    }

    private void choose(Intent i) {
        String gid = i == null ? null : i.getStringExtra(EXTRA_CHOOSE);
        if (gid == null || gid.isEmpty()) return;
        GroupKeepFlow.start(this, gid, i.getStringExtra("chooseKind"), i.getStringExtra("chooseTitle"));
    }

    /** Opened again while showing (a Keep from the Play tab, the notification): the new request is acted on. */
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String keep = intent == null ? null : intent.getStringExtra(EXTRA_KEEP);
        if (keep != null && !keep.isEmpty()) KeepFlow.start(this, keep, intent.getStringExtra("keepTitle"));
        choose(intent);
    }

    @Override protected void onResume() {
        super.onResume();
        KeepStore.get(this).refresh();
        // Automatic keeps whose removal is due go now (a finished book's 24 h, 30 days unplayed).
        KeepStore.get(this).autoSweepSoon();
        net.kckern.daylight.shellkit.LiveDownloads.listen(liveRedraw);
        fill();
    }

    @Override protected void onPause() {
        super.onPause();
        net.kckern.daylight.shellkit.LiveDownloads.unlisten(liveRedraw);
        main.removeCallbacks(tick);
    }

    private net.kckern.daylight.shellkit.MiniPlayer mini;

    @Override protected void onStart() {
        super.onStart();
        mini.start();
    }

    @Override protected void onStop() {
        mini.stop();
        super.onStop();
    }

    /** Each second the keep store publishes live bytes: the downloading rows redraw their words and bar, nothing else. */
    private void redrawLive() {
        if (rowsBox == null) return;
        KeepStore store = KeepStore.get(this);
        for (int i = 0; i < rowsBox.getChildCount(); i++) {
            View row = rowsBox.getChildAt(i);
            if (row.getTag() instanceof Row && ((Row) row.getTag()).shown != null) bind(store, row, ((Row) row.getTag()).shown);
        }
    }

    private final Runnable liveRedraw = this::redrawLive;

    /** What the top bar's ⋮ offers, from the last fill. */
    private boolean barFinished;
    private int barCount;
    private long barTotal;
    private static final int MENU_MORE = 1;

    @Override public boolean onCreateOptionsMenu(android.view.Menu menu) {
        if (barCount > 0) {
            MenuItem more = menu.add(0, MENU_MORE, 0, "More");
            android.graphics.drawable.Drawable d = getDrawable(net.kckern.daylight.shellkit.R.drawable.daylight_ic_more).mutate();
            d.setTint(t.inkMuted);
            more.setIcon(d);
            more.setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS);
        }
        return true;
    }

    /** The top bar's ⋮: Remove finished (when any is) and Remove all, in the item sheet. */
    private void barSheet() {
        KeepStore store = KeepStore.get(this);
        int count = barCount;
        long total = barTotal;
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "Downloads")
                .heading("On this phone", count + (count == 1 ? " item" : " items") + " · " + KeptIndex.size(total));
        if (barFinished) sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_check, "Remove finished", () -> confirm(
                "Remove finished books?", "Books you have finished are removed from this phone.",
                () -> store.removeFinished(this::say)));
        sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_clear_all, "Remove all", () -> confirm(
                "Remove all " + count + (count == 1 ? " item" : " items") + "?",
                KeptIndex.size(total) + " is freed on this phone.", () -> store.removeAll("remove_all", this::say)));
        UiTelemetry.event("Downloads", "keep.bar_menu", new JSONObject());
        sheet.show();
    }

    @Override public boolean onOptionsItemSelected(MenuItem item) {
        if (item.getItemId() == MENU_MORE) { barSheet(); return true; }
        if (item.getItemId() == android.R.id.home) { finish(); return true; }
        return super.onOptionsItemSelected(item);
    }

    /** The room line, notices and Remove buttons, above the rows; rebuilt only when what they say changes. */
    private LinearLayout head;
    private LinearLayout rowsBox;
    private net.kckern.daylight.shellkit.KeyedRows<JSONObject> rows;
    private String headShown;
    private LinearLayout autoBox;
    private String autoShown;

    /**
     * Refreshes the screen in place: the top part is redrawn only when its words change,
     * rows are kept by content id and update their own words and buttons, and only rows
     * that came or went are added or removed. A press on Pause or Remove survives the
     * 2-second refresh while something downloads.
     */
    private void fill() {
        main.removeCallbacks(tick);
        if (isFinishing()) return;
        KeepStore store = KeepStore.get(this);
        JSONObject room = store.room();
        List<JSONObject> items = KeptIndex.read(getFilesDir());
        KeptIndex.largestFirst(items);
        // A kept artist or author is one group with its units under it (spec §3.11).
        List<JSONObject> shownRows = net.kckern.daylight.shellkit.KeptGroups.rows(items);
        if (head == null) {
            head = new LinearLayout(this);
            head.setOrientation(LinearLayout.VERTICAL);
            column.addView(head);
            rowsBox = new LinearLayout(this);
            rowsBox.setOrientation(LinearLayout.VERTICAL);
            column.addView(rowsBox, flatRows(Space.S));
            autoBox = new LinearLayout(this);
            autoBox.setOrientation(LinearLayout.VERTICAL);
            column.addView(autoBox, flatRows(0));
            rows = new net.kckern.daylight.shellkit.KeyedRows<>(rowsBox, new net.kckern.daylight.shellkit.KeyedRows.Rows<JSONObject>() {
                @Override public String key(JSONObject k) { return net.kckern.daylight.shellkit.KeptGroups.key(k); }
                @Override public String signature(JSONObject k) { return k.toString(); }
                @Override public View create(JSONObject k) {
                    return isGroup(k) ? groupRow(KeepStore.get(DownloadsActivity.this), k) : row(KeepStore.get(DownloadsActivity.this), k);
                }
                @Override public View update(View row, JSONObject k) {
                    if (isGroup(k)) bindGroup(row, k);
                    else bind(KeepStore.get(DownloadsActivity.this), row, k);
                    return row;
                }
            });
        }
        boolean anyFinished = false;
        long total = 0;
        for (JSONObject k : items) { if (k.optBoolean("finished")) anyFinished = true; total += k.optLong("bytes"); }
        boolean restricted = KeepFlow.backgroundRestricted(this);
        String headNow = room.optString("room") + "|" + room.optString("over") + "|" + restricted + "|" + store.location
                + "|" + anyFinished + "|" + items.size() + "|" + total;
        if (!headNow.equals(headShown)) {
            headShown = headNow;
            fillHead(store, room, items.size(), total, anyFinished, restricted);
        }
        rows.show(shownRows);
        fillAuto(store.autoLogShown());
        boolean moving = false;
        for (JSONObject k : items) {
            String s = k.optString("state");
            if (KeptIndex.DOWNLOADING.equals(s) || KeptIndex.CHECKING.equals(s) || KeptIndex.REMOVING.equals(s)
                    || KeptIndex.UPDATING.equals(s) || KeptIndex.QUEUED.equals(s)) moving = true;
        }
        // Until the store has read the limit, refreshed each second so the room line is the real one.
        main.postDelayed(tick, !store.rulesKnown ? 1_000 : moving ? 2_000 : 10_000);
    }

    private void fillHead(KeepStore store, JSONObject room, int count, long total, boolean anyFinished, boolean restricted) {
        head.removeAllViews();
        head.addView(t.text(this, room.optString("room"), Type.BODY, t.ink, true));
        String over = room.optString("over");
        if (!over.isEmpty()) {
            TextView o = t.text(this, over, Type.LABEL, t.attention, false);
            o.setPadding(0, dp(Space.XS), 0, 0);
            head.addView(o);
        }
        if (restricted) {
            // Shown while it is true: downloads stop whenever the app is closed.
            TextView hint = t.text(this, "Downloads only run while the app is open: Android restricts it in the background.",
                    Type.LABEL, t.attention, false);
            hint.setPadding(0, dp(Space.S), 0, 0);
            head.addView(hint);
            // A text button whose words line up with the lines above (its own padding sits in the margin).
            TextView allow = button("Allow background use", "keep.allow_background", () -> KeepFlow.openBatterySettings(this));
            LinearLayout.LayoutParams allowLp = new LinearLayout.LayoutParams(-2, -2);
            allowLp.setMarginStart(-dp(Space.M));
            head.addView(allow, allowLp);
        }
        if (KeepRules.SD_MISSING.equals(store.location)) {
            head.addView(t.text(this, "On the SD card — not inserted. Nothing was deleted.", Type.LABEL, t.attention, false));
        }
        // Remove finished and Remove all are in the top bar's ⋮ (D12), not buttons here.
        barFinished = anyFinished;
        barCount = count;
        barTotal = total;
        invalidateOptionsMenu();
        if (count == 0) {
            TextView none = t.text(this, "Nothing is kept on this phone. Keep a book, an album or a playlist from Now playing's ⋮ or by "
                    + "pressing and holding it on the Play tab.", Type.LABEL, t.inkMuted, false);
            none.setPadding(0, dp(Space.M), 0, 0);
            head.addView(none);
        }
    }

    /**
     * Automatic keeps not on the phone (spec §3.10): "Not kept automatically: needs room", and
     * the ones removed in the last 7 days ("Removed: finished") with Keep again (a manual keep,
     * its size shown first). Redrawn only when the list changes.
     */
    private void fillAuto(List<JSONObject> log) {
        String now = log.toString();
        if (now.equals(autoShown)) return;
        autoShown = now;
        autoBox.removeAllViews();
        if (log.isEmpty()) return;
        TextView heading = t.text(this, "Not on this phone", Type.LABEL, t.inkMuted, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);   // API 28+; minSdk is 26
        heading.setPaddingRelative(dp(ListItem.FLAT_INSET_DP), dp(Space.XL), dp(ListItem.FLAT_INSET_DP), dp(Space.XS));
        autoBox.addView(heading);
        for (JSONObject e : log) {
            String cid = e.optString("contentId");
            String title = TextUtils.isEmpty(e.optString("title")) ? "Kept item" : e.optString("title");
            String line = AutoKeepLog.words(e);
            boolean skipped = AutoKeepLog.SKIPPED.equals(e.optString("kind"));
            // Shows what became of it; Keep (again) is its own button.
            ListItem row = new ListItem(this, t).headline(title).supporting(line, 2).passive();
            t.style(row.headlineView(), Type.BODY, t.ink, false);
            if (skippedLine(e)) row.supportingView().setTextColor(t.attention);
            TextView keep = Buttons.text(this, skipped ? "Keep" : "Keep again");
            keep.setOnClickListener(v -> KeepFlow.start(this, "c:" + cid, e.optString("title")));
            UiTelemetry.tag(keep, skipped ? "keep.auto.keep" : "keep.auto.keep_again");
            row.trailingAction(keep);
            row.describe(title + ". " + line);
            autoBox.addView(row);
        }
    }

    private static boolean skippedLine(JSONObject e) { return AutoKeepLog.SKIPPED.equals(e.optString("kind")); }

    /** A row's views, so a refresh changes its words and buttons without a new view. */
    private static final class Row {
        ImageView cover;
        TextView name, state;
        /** The item's progress inside its row while it downloads: filled when the length is known, sliding when not. */
        android.widget.ProgressBar bar;
        /** The state's icon at the row's end (D12); an error's icon retries when tapped. */
        android.widget.ImageButton icon;
        /** The row's ⋮. */
        View more;
        String glyphShown;
        /** The row's kept item as last drawn: the ⋮ sheet reads it when opened. */
        JSONObject shown;
        /** What the row shows now: the buttons read it when pressed, so a refresh need not rebuild them. */
        String title = "";
        long size, frees = -1;
        boolean shared;
    }

    private static boolean isGroup(JSONObject k) {
        return net.kckern.daylight.shellkit.KeptGroups.GROUP.equals(k.optString(net.kckern.daylight.shellkit.KeptGroups.ROW));
    }

    private static boolean isUnit(JSONObject k) {
        return net.kckern.daylight.shellkit.KeptGroups.UNIT.equals(k.optString(net.kckern.daylight.shellkit.KeptGroups.ROW));
    }

    /** A group's views: its words change in place; its ⋮ reads them when pressed. */
    private static final class GroupRow {
        ImageView cover;
        TextView name, line;
        View more;
        JSONObject shown;
    }

    /**
     * A kept artist or author: its name, "12 books · 4.2 GB", and a ⋮ with Choose… (the sheet
     * again, with what it holds checked) and "Remove all of <name>" (confirmed, with the total).
     * A flat row; its units follow, indented.
     */
    private View groupRow(KeepStore store, JSONObject g) {
        GroupRow h = new GroupRow();
        h.cover = new ImageView(this);
        h.cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        h.cover.setClipToOutline(true);
        h.cover.setBackground(t.round(t.tile, Radius.SMALL));
        ListItem row = new ListItem(this, t).leading(h.cover, 56).headline("").supporting("", 1);
        t.style(row.headlineView(), Type.TITLE, t.ink, true);
        h.name = row.headlineView();
        h.line = row.supportingView();
        // A group's row shows it; its ⋮ is the button (Choose…, Remove all of).
        row.passive();
        android.widget.ImageButton more = moreButton();
        more.setOnClickListener(v -> groupMenu(store, v, h.shown));
        UiTelemetry.tag(more, "keep.group.menu");
        row.trailingAction(more);
        h.more = more;
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(Space.M);
        row.setLayoutParams(lp);
        row.setTag(h);
        UiTelemetry.tag(row, "keep.group.row");
        bindGroup(row, g);
        return row;
    }

    private void bindGroup(View row, JSONObject g) {
        GroupRow h = (GroupRow) row.getTag();
        h.shown = g;
        String title = TextUtils.isEmpty(g.optString("title")) ? "Kept group" : g.optString("title");
        h.name.setText(title);
        String line = net.kckern.daylight.shellkit.KeptGroups.line(g);
        h.line.setText(line);
        ((ListItem) row).describe(title + ". " + line);
        if (h.more != null) h.more.setContentDescription("More for " + title);
        loadCover(h.cover, g.optString("art"));
    }

    private void groupMenu(KeepStore store, View anchor, JSONObject g) {
        if (g == null) return;
        JSONObject grp = g.optJSONObject("group");
        String gid = grp == null ? "" : grp.optString("id");
        String title = TextUtils.isEmpty(g.optString("title")) ? "this group" : g.optString("title");
        net.kckern.daylight.shellkit.ItemSheet.of(this, "Downloads")
                .heading(title, GroupKeepRules.noun(g.optString("kind"), g.optInt("units")) + " · " + KeptIndex.size(g.optLong("bytes")))
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_tune, "Choose…", () -> {
                    UiTelemetry.event("Downloads", "keep.group.choose", new JSONObject());
                    GroupKeepFlow.start(this, gid, g.optString("kind"), g.optString("title"));
                })
                .destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_delete, "Remove all of " + title, () -> {
                    int n = g.optInt("units");
                    confirm("Remove all of " + title + "?", GroupKeepRules.noun(g.optString("kind"), n) + " · "
                                    + KeptIndex.size(g.optLong("bytes")) + ". Anything also kept on its own stays.",
                            () -> store.removeGroup(gid, this::say));
                })
                .show();
    }

    /**
     * A kept item as a flat row (D12): cover, name, its state in words, the state's icon, and a
     * ⋮ whose item sheet holds the verbs (Retry, Resume, Pause, Use mobile data once, Remove).
     * A tap on the row opens the same sheet.
     */
    private View row(KeepStore store, JSONObject k) {
        Row h = new Row();
        h.cover = new ImageView(this);
        h.cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        h.cover.setClipToOutline(true);
        net.kckern.daylight.shellkit.CoverGlyph.behind(h.cover, t, net.kckern.daylight.shellkit.CoverGlyph.Kind.ALBUM, dp(56), t.radius(Radius.SMALL));
        ListItem row = new ListItem(this, t).leading(h.cover, 56).headline("").supporting("", 2);
        h.name = row.headlineView();
        h.state = row.supportingView();
        h.bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        h.bar.setMax(1000);
        h.bar.setProgressTintList(android.content.res.ColorStateList.valueOf(t.primary));
        h.bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(t.track));
        h.bar.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(t.primary));
        h.bar.setVisibility(View.GONE);
        row.below(h.bar, dp(3), Space.S);
        // The state's icon (an error's retries) and the ⋮: each its own button to TalkBack.
        LinearLayout end = new LinearLayout(this);
        end.setGravity(Gravity.CENTER_VERTICAL);
        h.icon = new android.widget.ImageButton(this);
        h.icon.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
        h.icon.setScaleType(ImageView.ScaleType.CENTER);
        end.addView(h.icon, new LinearLayout.LayoutParams(dp(48), dp(48)));
        android.widget.ImageButton more = moreButton();
        more.setOnClickListener(v -> rowSheet(KeepStore.get(this), h));
        UiTelemetry.tag(more, "keep.row.menu");
        end.addView(more, new LinearLayout.LayoutParams(dp(48), dp(48)));
        h.more = more;
        row.trailingAction(end);
        ((LinearLayout.LayoutParams) end.getLayoutParams()).setMarginEnd(-dp(Space.M));
        row.setOnClickListener(v -> rowSheet(KeepStore.get(this), h));
        UiTelemetry.tag(row, "keep.row");
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        // A unit of a group sits under it, indented.
        if (isUnit(k)) lp.setMarginStart(dp(Space.XL));
        row.setLayoutParams(lp);
        row.setTag(h);
        bind(store, row, k);
        return row;
    }

    /** A row's ⋮: 48 dp, muted. */
    private android.widget.ImageButton moreButton() {
        android.widget.ImageButton more = new android.widget.ImageButton(this);
        more.setImageResource(net.kckern.daylight.shellkit.R.drawable.daylight_ic_more);
        more.setImageTintList(android.content.res.ColorStateList.valueOf(t.inkMuted));
        more.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
        more.setScaleType(ImageView.ScaleType.CENTER);
        more.setMinimumWidth(dp(48));
        more.setMinimumHeight(dp(48));
        return more;
    }

    /** Flat rows reach into the page margin so their words line up with the lines above (ListItem). */
    private LinearLayout.LayoutParams flatRows(int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(topDp);
        lp.setMarginStart(-dp(ListItem.FLAT_INSET_DP));
        lp.setMarginEnd(-dp(ListItem.FLAT_INSET_DP));
        return lp;
    }

    /** One kept collection's words and state icon on its row (new or refreshed). The icon changes only with the state. */
    private void bind(KeepStore store, View row, JSONObject k) {
        Row h = (Row) row.getTag();
        String cid = k.optString("contentId");
        String title = TextUtils.isEmpty(k.optString("title")) ? "Kept item" : k.optString("title");
        net.kckern.daylight.shellkit.LiveDownload live = net.kckern.daylight.shellkit.LiveDownloads.get(cid);
        String words = KeptIndex.describe(k, live);
        long size = Math.max(k.optLong("bytes"), k.optLong("expectedBytes"));
        h.name.setText(title);
        h.state.setText(words + (live == null && size > 0 && !words.contains("MB") && !words.contains("GB") ? " · " + KeptIndex.size(size) : ""));
        showBar(h, live);
        loadCover(h.cover, k.optString("art"));
        // Stable while it downloads (the words change every second and would be read out each time).
        ((ListItem) row).describe(title + ". " + (live == null ? words : live.stalled() ? "Stalled" : "Downloading"));
        h.title = title;
        h.size = size;
        h.frees = k.has("frees") ? k.optLong("frees") : -1;
        h.shared = k.optBoolean("shared");
        h.shown = k;
        if (h.more != null) h.more.setContentDescription("More for " + title);
        KeepRowState.Glyph g = KeepRowState.glyph(k, live != null && live.stalled());
        if (g.name().equals(h.glyphShown)) return;
        h.glyphShown = g.name();
        int icon, tint;
        String said;
        switch (g) {
            case KEPT: icon = R.drawable.daylight_np_kept; tint = t.primary; said = "On this phone"; break;
            case MOVING: icon = R.drawable.daylight_np_downloading; tint = t.inkMuted; said = words; break;
            case PAUSED: icon = net.kckern.daylight.shellkit.R.drawable.daylight_mini_pause; tint = t.inkMuted; said = "Paused"; break;
            case ERROR: case STALLED: icon = net.kckern.daylight.shellkit.R.drawable.daylight_ic_replay; tint = t.attention; said = "Try again"; break;
            default: icon = R.drawable.daylight_np_downloading; tint = t.disabled; said = words; break;
        }
        h.icon.setImageResource(icon);
        h.icon.setImageTintList(android.content.res.ColorStateList.valueOf(tint));
        h.icon.setContentDescription(said);
        h.icon.setTooltipText(said);
        boolean acts = g == KeepRowState.Glyph.ERROR || g == KeepRowState.Glyph.STALLED;
        h.icon.setClickable(acts);
        h.icon.setFocusable(acts);
        h.icon.setImportantForAccessibility(acts ? View.IMPORTANT_FOR_ACCESSIBILITY_YES : View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        h.icon.setOnClickListener(!acts ? null : g == KeepRowState.Glyph.STALLED
                ? v -> { UiTelemetry.event("Downloads", "keep.restart", new JSONObject()); store.restart(cid, this::say); }
                : v -> { UiTelemetry.event("Downloads", "keep.retry", new JSONObject()); store.retry(cid, this::say); });
    }

    /** The bar inside a downloading row: filled by the item's progress, sliding while its length is unknown, gone otherwise. */
    private void showBar(Row h, net.kckern.daylight.shellkit.LiveDownload live) {
        if (live == null) { h.bar.setVisibility(View.GONE); return; }
        h.bar.setVisibility(View.VISIBLE);
        float f = live.fraction();
        // A stalled bar stands still at where it got to; only a live transfer of unknown length slides.
        boolean slides = f < 0 && !live.stalled();
        if (h.bar.isIndeterminate() != slides) h.bar.setIndeterminate(slides);
        if (!slides) h.bar.setProgress(Math.round(Math.max(0f, f) * 1000));
    }

    /** A kept row's item sheet (D17): the item, then its verbs for its state, Remove last. */
    private void rowSheet(KeepStore store, Row h) {
        JSONObject k = h.shown;
        if (k == null) return;
        String cid = k.optString("contentId");
        boolean unit = isUnit(k);
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "Downloads")
                .item(k.optString("art"), net.kckern.daylight.shellkit.CoverGlyph.Kind.ALBUM, h.title, "", h.state.getText().toString());
        net.kckern.daylight.shellkit.LiveDownload live = net.kckern.daylight.shellkit.LiveDownloads.get(cid);
        for (KeepRowState.Verb v : KeepRowState.verbs(k, live != null && live.stalled())) {
            switch (v) {
                case RESTART: sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_replay, "Try again", () -> store.restart(cid, this::say)); break;
                case RETRY: sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_replay, "Try again", () -> store.retry(cid, this::say)); break;
                case RESUME: sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_download, "Resume download", () -> { store.resume(cid); fill(); }); break;
                case PAUSE: sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_stop, "Pause download", () -> { store.pause(cid); fill(); }); break;
                case MOBILE_ONCE: sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_download, "Use mobile data once", () -> store.useMobileDataOnce(cid)); break;
                case REMOVE:
                    // What is really freed: only the tracks no other keep holds (shared copies stay).
                    sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_delete, "Remove from this phone", () -> confirm("Remove " + h.title + "?",
                            GroupKeepRules.freedLine(h.frees >= 0 ? h.frees : h.size, h.shared) + (unit ? " The rest of the group stays." : ""),
                            () -> { if (unit) store.removeUnit(cid, this::say); else store.remove(cid, "remove", this::say); }));
                    break;
                default: break;
            }
        }
        UiTelemetry.event("Downloads", "keep.row.sheet", new JSONObject());
        sheet.show();
    }

    /** A cover seen before draws in this frame (the memory cache); others load off the main thread. */
    private void loadCover(ImageView into, String art) {
        if (art == null) art = "";
        if (art.equals(into.getTag())) return;
        into.setTag(art);
        into.setImageDrawable(null);
        if (art.isEmpty()) return;
        Bitmap hit = net.kckern.daylight.shellkit.PlaylistArtwork.cached(art, 160);
        if (hit != null) { into.setImageBitmap(hit); return; }
        final String url = art;
        covers.execute(() -> {
            Bitmap b = net.kckern.daylight.shellkit.PlaylistArtwork.load(url, 160);
            if (b != null) main.post(() -> { if (!isDestroyed() && url.equals(into.getTag())) into.setImageBitmap(b); });
        });
    }

    /** A secondary action as a text button (no pill, no accent text: rules 2 and 4). */
    private TextView button(String label, String tag, Runnable run) {
        TextView b = Buttons.text(this, label);
        b.setOnClickListener(v -> run.run());
        UiTelemetry.tag(b, tag);
        return b;
    }

    private void confirm(String title, String message, Runnable yes) {
        new AlertDialog.Builder(this, DaylightTheme.alert()).setTitle(title).setMessage(message)
                .setPositiveButton("Remove", (d, w) -> yes.run()).setNegativeButton("Cancel", null).show();
    }

    private void say(String line) {
        if (isFinishing() || isDestroyed()) return;
        Toast.makeText(this, line, Toast.LENGTH_LONG).show();
        fill();
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    @Override protected void onDestroy() {
        mini.release();
        covers.shutdownNow();
        super.onDestroy();
    }
}
