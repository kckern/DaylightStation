package net.kckern.daylight.cap.widgets.shell;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.util.Log;
import android.graphics.Bitmap;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.text.TextWatcher;
import android.text.Editable;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.ListView;
import android.widget.TextView;

import net.kckern.daylight.shellkit.AdaptiveSheet;
import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DrivingRadioSettings;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.WindowClass;

/** The launcher supplies the widget ID. The playlist selection comes from private setup state. */
public class ButtonWidgetConfigActivity extends Activity {
    private static final String TAG = "Daylight-Widget";
    private int widgetId;
    /**
     * Where the picked playlist will play: this phone unless a speaker was chosen on the chip.
     * Back to this phone each time the chooser opens (almost every widget plays here).
     */
    private String target = WidgetTarget.LOCAL, targetName = "";
    private final java.util.List<WidgetTarget.Speaker> speakers = new java.util.ArrayList<>();
    private TextView destinationChip;
    private boolean restored, reconfiguring;
    /** The destination list while it is open, so late "Off" answers redraw it. */
    private net.kckern.daylight.shellkit.ItemSheet destinationSheet;
    private OffReader offReader;

    @Override protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(net.kckern.daylight.shellkit.DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        // A cold process: the payload attaches now, so the speaker list read (and the playlists) find it.
        net.kckern.daylight.shellkit.ShellStart.ensure(this);
        setResult(RESULT_CANCELED);
        widgetId = state == null
                ? getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                : state.getInt("widgetId");
        if (state != null) {
            restored = true;
            target = state.getString("target", WidgetTarget.LOCAL);
            targetName = state.getString("targetName", "");
        }
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        if (!ButtonWidgetProvider.owns(this, manager, widgetId)) {
            Log.w(TAG, "the chooser was opened for a widget that is not a Daylight button");
            finish();
            return;
        }

        PlacementStore store = new PlacementStore(this);
        setTitle("Choose a playlist");
        // A widget that already has a playlist is reconfigured: the same chooser, and the pick replaces it.
        reconfiguring = !ButtonWidgetProvider.chosen(this, widgetId).isEmpty();
        DaylightTheme t = DaylightTheme.of(this);
        int side = Space.px(this, WindowClass.of(this).marginDp());
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setFocusableInTouchMode(true);
        // The sheet's own heading (the dialog's title bar is off: it would sit outside the sheet's corners).
        TextView heading = t.text(this, "Choose a playlist", DaylightTheme.Type.HEADLINE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        heading.setPadding(side, Space.px(this, Space.XL), side, Space.px(this, Space.M));
        layout.addView(heading);
        // Every playlist, searchable. The ones already in use come first.
        layout.addView(PlaylistPicker.view(this, entry -> {
            DrivingRadioSettings settings = new DrivingRadioSettings(this);
            settings.remember(entry.id, entry.title, entry.art);
            PlaylistPicker.cacheCover(this, entry.id, entry.art);
            assign(store, manager, entry.id, reconfiguring);
        }, destinationChip(t)), new LinearLayout.LayoutParams(-1, 0, 1));
        // A visible way out: Cancel leaves the widget as it was (no pick, nothing changed).
        TextView cancel = Buttons.text(this, "Cancel");
        cancel.setOnClickListener(v -> finish());
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(side, Space.px(this, Space.XS), side - Space.px(this, Space.M), Space.px(this, Space.S));
        actions.addView(cancel);
        layout.addView(actions, new LinearLayout.LayoutParams(-1, -2));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
                | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        setContentView(layout);
        present();
        layout.requestFocus();
    }

    /**
     * The chooser in its window class's form (shell-kit AdaptiveSheet): a tall bottom sheet on a
     * phone, a centred dialog on a wide screen, on the page color.
     */
    private void present() {
        AdaptiveSheet.presentActivity(this, DaylightTheme.of(this).background, true);
    }

    /**
     * "On this phone ▾" after Sort, only when the household has a speaker: a quiet way to send
     * this widget to a hub speaker instead. Drawn at once from the phone home's cached target
     * list, then the household's list is read from the payload (the same "screens" op Browse's
     * Play on reads) and replaces it, here and in the cache: the cache is only a first paint,
     * and an old one named speakers that were since renamed, removed or added. Hidden while
     * there is no speaker, so the row is as it always was.
     */
    private View destinationChip(DaylightTheme t) {
        SharedPreferences home = getSharedPreferences("daylight.home", MODE_PRIVATE);
        String cached = home.getString("screens", "");
        speakers.clear();
        speakers.addAll(WidgetTarget.speakers(cached));
        destinationChip = PlaylistPicker.text(this, "", DaylightTheme.Type.LABEL, t.inkMuted, false);
        destinationChip.setSingleLine(true);
        destinationChip.setEllipsize(android.text.TextUtils.TruncateAt.END);
        destinationChip.setMaxWidth(Space.px(this, 180));
        destinationChip.setPadding(Space.px(this, Space.L), Space.px(this, Space.M), 0, Space.px(this, Space.M));
        destinationChip.setOnClickListener(v -> chooseDestination());
        applySpeakers();
        refreshSpeakers(home, cached);
        return destinationChip;
    }

    /** The person picked a destination on the chip: a later list keeps it while it is still listed. */
    private boolean pickedByHand;

    /** Places the chip for the current list: where it starts, a vanished speaker back to this phone, the Off marks read. */
    private void applySpeakers() {
        if (!restored && !pickedByHand) {
            // A new placement starts on this phone; a reconfigured widget on its own speaker.
            String[] start = WidgetTarget.initial(getSharedPreferences(PlacementStore.PREFS, MODE_PRIVATE), widgetId,
                    reconfiguring, speakers);
            target = start[0];
            targetName = start[1];
        }
        // A chosen speaker that left the list goes back to this phone; one still listed takes its current name.
        boolean known = false;
        for (WidgetTarget.Speaker s : speakers) {
            if (s.id.equals(target)) { known = true; targetName = s.name; }
        }
        if (!known) { target = WidgetTarget.LOCAL; targetName = ""; }
        destinationChip.setVisibility(WidgetTarget.chipShown(speakers) ? View.VISIBLE : View.GONE);
        drawChip();
        if (offReader != null) offReader.cancel();
        if (WidgetTarget.chipShown(speakers)) readOff();
    }

    /** The household's speaker list, read once off the main thread; the chooser and the cache take it. */
    private void refreshSpeakers(SharedPreferences home, String cached) {
        Thread read = new Thread(() -> {
            String fresh = null;
            try {
                fresh = WidgetTarget.screensItems(net.kckern.daylight.api.PayloadPort.named("media")
                        .call(new org.json.JSONObject().put("op", "screens").toString(), LIST_MS));
            } catch (Exception unanswered) {
                Log.i(TAG, "widget chooser: the household list did not answer, the cached one stays: "
                        + unanswered.getClass().getSimpleName());
            }
            String list = fresh;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || list == null) return;
                if (!list.equals(cached)) home.edit().putString("screens", list).apply();
                java.util.List<WidgetTarget.Speaker> now = WidgetTarget.refreshed(new java.util.ArrayList<>(speakers), list);
                boolean changed = !sameSpeakers(now, speakers);
                Log.i(TAG, "widget chooser: household list read, " + now.size() + " speakers" + (changed ? ", changed" : ""));
                if (!changed) return;
                speakers.clear();
                speakers.addAll(now);
                listReplaced = true;
                // An open destination list is left as it is under the finger: the next open shows the
                // new list, and a pick from the old one is checked against it (pick).
                applySpeakers();
            });
        }, "Daylight-widget-speakers");
        read.setDaemon(true);
        read.start();
    }

    /** The household's list replaced the cached one: an open destination list is no longer redrawn under the finger. */
    private boolean listReplaced;

    /** How long the household list read may take. */
    static final long LIST_MS = 6_000;

    private static boolean sameSpeakers(java.util.List<WidgetTarget.Speaker> a, java.util.List<WidgetTarget.Speaker> b) {
        if (a.size() != b.size()) return false;
        for (int i = 0; i < a.size(); i++) {
            if (!a.get(i).id.equals(b.get(i).id) || !a.get(i).name.equals(b.get(i).name)) return false;
        }
        return true;
    }

    private void drawChip() {
        if (destinationChip == null) return;
        destinationChip.setText(WidgetTarget.chipLabel(WidgetTarget.remote(target) ? targetName : ""));
        destinationChip.setContentDescription((WidgetTarget.remote(target) ? "Plays on " + targetName : "Plays on this phone")
                + ". Tap to choose where");
    }

    /** This phone first and checked by default, then each speaker by name (an off one marked Off). */
    private void chooseDestination() {
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "WidgetChooser")
                .heading("Play on", "Where this widget plays its playlist");
        boolean local = !WidgetTarget.remote(target);
        sheet.row(local ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_check : net.kckern.daylight.shellkit.R.drawable.daylight_ic_phone,
                "This phone", local ? "Selected" : null, () -> pick(WidgetTarget.LOCAL, ""));
        for (WidgetTarget.Speaker s : speakers) {
            boolean chosen = s.id.equals(target);
            String detail = s.off ? (chosen ? "Off \u00b7 Selected" : "Off") : chosen ? "Selected" : null;
            sheet.row(chosen ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_check : net.kckern.daylight.shellkit.R.drawable.daylight_ic_speaker,
                    s.name, detail, () -> pick(s.id, s.name));
        }
        destinationSheet = sheet;
        sheet.show();
    }

    /** The "Off" answers, all at once (OffReader): an open destination list is drawn again, once. */
    void offChanged() {
        // After the household's list replaced the cached one, an open list is never redrawn (the next open has the marks).
        if (listReplaced || isFinishing() || destinationSheet == null || !destinationSheet.showing()) return;
        destinationSheet.dismiss();
        chooseDestination();
    }

    @Override protected void onDestroy() {
        if (offReader != null) offReader.cancel();
        if (destinationSheet != null && destinationSheet.showing()) destinationSheet.dismiss();
        super.onDestroy();
    }

    private void pick(String id, String name) {
        // Picked from a list drawn before the household's list arrived: only a speaker still listed counts.
        String[] checked = WidgetTarget.pickable(id, name, speakers);
        if (!checked[0].equals(id)) Log.i(TAG, "widget chooser: the picked speaker left the list, this phone instead");
        id = checked[0];
        name = checked[1];
        pickedByHand = true;
        target = id;
        targetName = name;
        Log.i(TAG, "widget chooser destination " + WidgetTarget.kind(id));
        drawChip();
    }

    /** Each speaker's session, read once in parallel (OffReader): one that answers off is marked "Off" in the list. */
    private void readOff() {
        offReader = new OffReader(this, new java.util.ArrayList<>(speakers));
        offReader.start();
    }

    /**
     * Reads every speaker's session at once, all within READ_MS overall, on its own threads.
     * The answers are collected and applied together once every read is done (or the time is
     * up): an open list is redrawn at most once, and only when a speaker turned out to be off,
     * so nothing jumps under a finger more than that once. It holds the chooser only weakly
     * and posts to the main looper; cancel() (onDestroy) drops the answers.
     */
    static final class OffReader {
        static final long READ_MS = 3_000;
        private final java.lang.ref.WeakReference<ButtonWidgetConfigActivity> chooser;
        private final java.util.List<WidgetTarget.Speaker> speakers;
        private final java.util.Set<String> off = java.util.concurrent.ConcurrentHashMap.newKeySet();
        private final java.util.concurrent.atomic.AtomicInteger left = new java.util.concurrent.atomic.AtomicInteger();
        private final java.util.concurrent.atomic.AtomicBoolean cancelled = new java.util.concurrent.atomic.AtomicBoolean();
        private final java.util.concurrent.atomic.AtomicBoolean finished = new java.util.concurrent.atomic.AtomicBoolean();
        private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());

        OffReader(ButtonWidgetConfigActivity chooser, java.util.List<WidgetTarget.Speaker> speakers) {
            this.chooser = new java.lang.ref.WeakReference<>(chooser);
            this.speakers = speakers;
        }

        void cancel() { cancelled.set(true); }

        void start() {
            long deadline = android.os.SystemClock.elapsedRealtime() + READ_MS;
            left.set(speakers.size());
            // Whatever has answered by then is applied, even if a read is still out.
            main.postDelayed(this::finish, READ_MS + 100);
            for (WidgetTarget.Speaker s : speakers) {
                Thread t = new Thread(() -> {
                    try {
                        long wait = deadline - android.os.SystemClock.elapsedRealtime();
                        if (wait <= 0 || cancelled.get()) return;
                        String body = new org.json.JSONObject().put("op", "screen-session").put("device", s.id).toString();
                        if (WidgetTarget.offIn(new org.json.JSONObject(
                                net.kckern.daylight.api.PayloadPort.named("media").call(body, wait)))) off.add(s.id);
                    } catch (Exception unknown) {
                        // Not known: listed without a mark.
                    } finally {
                        if (left.decrementAndGet() == 0) main.post(this::finish);
                    }
                }, "Daylight-widget-speaker");
                t.setDaemon(true);
                t.start();
            }
        }

        /** Once: marks the off speakers and, when that changed anything, redraws an open list. */
        private void finish() {
            if (!finished.compareAndSet(false, true) || cancelled.get()) return;
            boolean changed = false;
            for (WidgetTarget.Speaker s : speakers) {
                boolean now = off.contains(s.id);
                if (now != s.off) { s.off = now; changed = true; }
            }
            ButtonWidgetConfigActivity c = chooser.get();
            if (changed && c != null) c.offChanged();
        }
    }

    private void assign(PlacementStore store, AppWidgetManager manager, String contentId, boolean replace) {
        if (!ButtonWidgetProvider.owns(this, manager, widgetId)
                || !store.assignStaged(contentId, widgetId, replace, target, targetName)) {
            showMessage("This playlist is no longer available. Add the widget again to refresh the list.");
            return;
        }
        // A new pick starts with the plain card, never the last start's words.
        net.kckern.daylight.shellkit.SpeakerWidgetState.forget(this, widgetId);
        try {
            manager.updateAppWidget(widgetId, ButtonWidgetProvider.render(this, widgetId));
        } catch (RuntimeException e) {
            Log.w(TAG, "could not draw the button: " + e.getClass().getSimpleName());
        }
        Log.i(TAG, "widget assigned, plays on " + WidgetTarget.kind(target));
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
        finish();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt("widgetId", widgetId);
        state.putString("target", target);
        state.putString("targetName", targetName);
    }

    private void showMessage(String text) {
        DaylightTheme t = DaylightTheme.of(this);
        TextView message = t.style(new TextView(this), DaylightTheme.Type.BODY, t.ink, false);
        int side = Space.px(this, WindowClass.of(this).marginDp());
        message.setPadding(side, Space.px(this, Space.XL), side, Space.px(this, Space.XL));
        message.setText(text);
        setContentView(message);
        present();
    }
}
