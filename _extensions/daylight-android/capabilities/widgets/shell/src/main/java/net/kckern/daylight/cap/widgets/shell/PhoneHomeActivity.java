package net.kckern.daylight.cap.widgets.shell;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import net.kckern.daylight.shellkit.ThemeColors;
import net.kckern.daylight.shellkit.UiTelemetry;
import net.kckern.daylight.shellkit.NowPlayingNote;
import net.kckern.daylight.shellkit.PlaylistArtwork;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.*;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.shellkit.AdaptiveGrid;
import net.kckern.daylight.shellkit.AdaptiveNav;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.ListItem;
import net.kckern.daylight.shellkit.MaxWidthFrame;
import net.kckern.daylight.shellkit.Motion;
import net.kckern.daylight.shellkit.Shelf;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.WindowClass;
import net.kckern.daylight.shellkit.DaylightTheme.Radius;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import net.kckern.daylight.shellkit.ShellStart;
import net.kckern.daylight.shellkit.PlaylistWidgetState;
import net.kckern.daylight.shellkit.SurfaceCache;
import net.kckern.daylight.shellkit.DrivingRadioSettings;
import net.kckern.daylight.shellkit.LauncherCaptureShortcut;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The phone launcher. Incoming intents never select or run an action. */
public class PhoneHomeActivity extends Activity {
    private static final String NOW_PLAYING = "net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity";
    private final net.kckern.daylight.shellkit.TapGuard playGuard = new net.kckern.daylight.shellkit.TapGuard();
    // Bookmarks, actions, Continue and the screens list are asked at once, not one behind another.
    private final ExecutorService worker = Executors.newFixedThreadPool(4);
    private JSONArray pages = new JSONArray();
    private JSONArray configuredActions = new JSONArray();
    private LinearLayout column;
    /**
     * The grid the rows being added go into (design system: boxed choices, flat list items or
     * game tiles flow into columns by the window's width); a section heading ends it.
     */
    private AdaptiveGrid grid;
    private int gridKind;
    private static final int GRID_BOXES = 1, GRID_LIST = 2, GRID_COVERS = 4;
    /** The window's size class (Material 3), read each time the home is drawn. */
    private WindowClass wc = WindowClass.COMPACT;
    private LinearLayout placementPanel;
    private PlacementStore placements;
    private final List<View> setupRows = new ArrayList<>();
    private final Handler timer = new Handler(android.os.Looper.getMainLooper());
    private final Runnable placementTimeout = this::drawPlacement;
    /** Requests whose "Android did not confirm" is already logged (drawPlacement runs often). */
    private final java.util.Set<String> unconfirmedLogged = new java.util.HashSet<>();
    private String addedSeen = "";
    /** The confirmed placement requests already shown, so each new one is announced once. */
    private java.util.Set<String> confirmedSeen = new java.util.HashSet<>();
    private final SharedPreferences.OnSharedPreferenceChangeListener placementChanged =
            (prefs, key) -> onPlacementChanged();
    private final ExecutorService artworkWorker = Executors.newFixedThreadPool(3);
    private LinearLayout playlistScreen;
    private LinearLayout playlistGrid;
    private LinearLayout playlistRow;
    private TextView playlistStatus;
    private boolean observingPlacement;
    /** The Services (bookmarks) and Capture (actions) answers: until each comes only its tab says it is loading. */
    private boolean pagesLoaded, actionsLoaded;
    private String pagesError, actionsError;
    /** A wait for the payload to attach, after which the failed loads run again on their own. */
    private boolean retryArmed;
    private boolean launcherPicker;
    private DaylightTheme t;

    @Override protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Covers of collections kept on this phone show offline (media-service saves them).
        net.kckern.daylight.shellkit.PlaylistArtwork.useKept(new java.io.File(getFilesDir(), "kept-art"));
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        t = DaylightTheme.of(this);
        launcherPicker = Intent.ACTION_CREATE_SHORTCUT.equals(getIntent().getAction());
        if (launcherPicker) setResult(RESULT_CANCELED);
        placements = new PlacementStore(this);
        swipe = makeSwipe();
        addedSeen = placements.addedSignature();
        confirmedSeen = placements.addedRequestIds();
        getWindow().setStatusBarColor(t.background);
        getWindow().setNavigationBarColor(t.background);
        // Dark bar icons on the light page; the system's light icons on the dark one.
        getWindow().getDecorView().setSystemUiVisibility(t.dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        ShellStart.ensure(this);
        // The screens in the top row of the share sheet (Direct Share), refreshed on every start; absent in a build without quick-input.
        try { Class.forName("net.kckern.daylight.cap.quickinput.shell.DirectSharePublisher").getMethod("refreshAsync", android.content.Context.class).invoke(null, this); }
        catch (ReflectiveOperationException | RuntimeException absent) { /* no sharing in this build */ }
        draw();
        refresh();
    }

    @Override protected void onStart() {
        super.onStart();
        // Opened: kept downloads catch up (after an update, a reboot), kept lists re-sync online.
        keepJob("resync-open", "");
        if (mini != null) mini.start();
        net.kckern.daylight.shellkit.LiveDownloads.listen(liveRedraw);
        if (keptBox != null) fillKept();   // a collection kept from Now playing shows on return (in place)
        if (continueBox != null && continueBox.getParent() != null) {
            // Redrawn from the last answer (the offline marks follow the network now), then asked
            // again: a book marked finished or hidden elsewhere leaves at once, not minutes later.
            loadContinue(continueBox);
        }
        if (watchingBox != null && watchingBox.getParent() != null) loadWatching(watchingBox);
        if (!launcherPicker) {
            observingPlacement = true;
            placements.prefs.registerOnSharedPreferenceChangeListener(placementChanged);
            drawPlacement();
            // Back from Home (an icon removed there) or from a game: each game's state is asked again.
            if (tab == HomeSections.GAMES && pageHost != null) loadGames();
        }
    }

    @Override protected void onStop() {
        if (mini != null) mini.stop();
        observingPlacement = false;
        placements.prefs.unregisterOnSharedPreferenceChangeListener(placementChanged);
        timer.removeCallbacks(placementTimeout);
        timer.removeCallbacks(keptTick);
        timer.removeCallbacks(gamePoll);
        net.kckern.daylight.shellkit.LiveDownloads.unlisten(liveRedraw);
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (mini != null) mini.release();
        worker.shutdownNow();
        artworkWorker.shutdownNow();
        super.onDestroy();
    }

    private interface Reply { void accept(JSONObject reply); }

    private void call(String port, String body, Reply success) {
        call(port, body, success, this::toast);
    }

    /**
     * Asks the payload on {@code port}. A cold start is waited for as long as the loader
     * gives a payload to start (PayloadReady), never dropped after a shorter timer; the
     * failure words are "Starting Daylight…" while it still starts, or the loader's own.
     */
    private void call(String port, String body, Reply success, java.util.function.Consumer<String> failure) {
        // The service is on demand: Android stops it after a while in the background, so a screen
        // left open can come back to no payload. Start it again before asking.
        ShellStart.ensure(this);
        worker.execute(() -> {
            try {
                net.kckern.daylight.shellkit.PayloadReady.Answer ready = net.kckern.daylight.shellkit.PayloadReady.await(port);
                if (!ready.ready()) {
                    runOnUiThread(() -> { if (!isDestroyed() && !isFinishing()) failure.accept(ready.words()); });
                    return;
                }
                JSONObject result = new JSONObject(PayloadPort.named(port).call(body, 1000));
                runOnUiThread(() -> { if (!isDestroyed() && !isFinishing()) success.accept(result); });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    String message = e instanceof PayloadPort.NotReadyException ? net.kckern.daylight.shellkit.PayloadReady.STARTING : e.getMessage();
                    failure.accept(message == null ? "Could not complete the action." : message);
                });
            }
        });
    }

    private JSONObject request(String op, String... fields) {
        JSONObject result = new JSONObject();
        try {
            result.put("op", op);
            for (int i = 0; i < fields.length; i += 2) result.put(fields[i], fields[i + 1]);
        } catch (org.json.JSONException invalid) { throw new IllegalArgumentException(invalid); }
        return result;
    }

    /**
     * Asks for the bookmarks (Services) and the actions (Capture), both at once. The tabs, Play
     * and Connect are drawn before either answers; only the tab whose answer it is redraws.
     * A load that could not run (Daylight still starting) runs again on its own the moment
     * the payload attaches: there is no Try again to press.
     */
    private void refresh() {
        if (!pagesLoaded) pagesError = null;
        if (!actionsLoaded) actionsError = null;
        seedFromLast();
        SharedPreferences last = getSharedPreferences("daylight.home", MODE_PRIVATE);
        call("phone-bookmarks", request("list").toString(), result -> {
            pages = result.optJSONArray("items");
            if (pages == null) pages = new JSONArray();
            pagesLoaded = pagesFresh = true;
            pagesError = null;
            last.edit().putString("pages", pages.toString()).apply();
            answered(0);
        }, message -> { pagesError = message; answered(0); retryWhenAttached("phone-bookmarks"); });
        call("phone-pin-action", "", actions -> {
            configuredActions = actions.optJSONArray("items");
            if (configuredActions == null) configuredActions = new JSONArray();
            actionsLoaded = actionsFresh = true;
            actionsError = null;
            last.edit().putString("actions", configuredActions.toString()).apply();
            answered(1);
        }, message -> { actionsError = message; answered(1); retryWhenAttached("phone-pin-action"); });
    }

    /** This payload run's own answers have come (the shown ones may be the last run's). */
    private boolean pagesFresh, actionsFresh;

    /**
     * A cold start draws Services and Capture from the last answers at once (audit H17: they
     * said "Loading…" until the payload was up); this run's answers replace them.
     */
    private void seedFromLast() {
        SharedPreferences last = getSharedPreferences("daylight.home", MODE_PRIVATE);
        try {
            if (!pagesLoaded && last.contains("pages")) { pages = new JSONArray(last.getString("pages", "[]")); pagesLoaded = true; }
            if (!actionsLoaded && last.contains("actions")) {
                configuredActions = new JSONArray(last.getString("actions", "[]"));
                actionsLoaded = true;
            }
        } catch (Exception unreadable) { /* asked afresh */ }
    }

    /** An answer for tab {@code which} came: that tab is redrawn when it is the one showing. */
    private void answered(int which) {
        if (launcherPicker) { rebuildPage(); return; }
        // The bar shows Games only on a device with game actions, which this answer says.
        if (which == HomeSections.CAPTURE && nav != null) fillTabs();
        if (playlistScreen == null && tab == which) rebuildPage();
    }

    /** Waits (off the main thread) for the payload's port, then loads again. One wait at a time. */
    private void retryWhenAttached(String port) {
        if (retryArmed) return;
        retryArmed = true;
        new Thread(() -> {
            boolean attached = PayloadPort.named(port).awaitReady(10 * 60_000L);
            runOnUiThread(() -> {
                retryArmed = false;
                if (attached && !isDestroyed() && !isFinishing() && (!pagesFresh || !actionsFresh)) refresh();
            });
        }, "Daylight-home-retry").start();
    }

    private static final String[] TABS = HomeSections.NAMES;
    /** The section shown (HomeSections: 0 Services, 1 Capture, 2 Play, 3 Connect); a cold start opens on Play. */
    private int tab = HomeSections.first();
    /** Made in onCreate: a detector needs the activity's context, which does not exist yet at construction. */
    private android.view.GestureDetector swipe;

    private android.view.GestureDetector makeSwipe() {
        return new android.view.GestureDetector(this,
                new android.view.GestureDetector.SimpleOnGestureListener() {
                    @Override public boolean onFling(android.view.MotionEvent down, android.view.MotionEvent up, float vx, float vy) {
                        // A clear sideways flick on the tabs' page moves to the next or previous tab.
                        if (!tabsShown() || Math.abs(vx) < 900 || Math.abs(vx) < Math.abs(vy) * 1.8f) return false;
                        // A flick along a shelf scrolls the shelf, not the tabs.
                        if (inShelf(down)) return false;
                        // The neighbour in the bar's order (Play, Capture, Connect, Services).
                        selectTab(HomeSections.step(tab, vx < 0 ? 1 : -1, gamesOnDevice()), vx < 0 ? 1 : -1);
                        return false;
                    }
                });
    }

    /** The Continue shelf, whose sideways swipes are its own. */
    private View shelfView;

    private boolean inShelf(android.view.MotionEvent down) {
        if (down == null || shelfView == null || !shelfView.isShown()) return false;
        android.graphics.Rect r = new android.graphics.Rect();
        return shelfView.getGlobalVisibleRect(r) && r.contains((int) down.getRawX(), (int) down.getRawY());
    }

    private boolean tabsShown() {
        return !launcherPicker && playlistScreen == null;
    }

    @Override public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        if (swipe != null) swipe.onTouchEvent(event);
        return super.dispatchTouchEvent(event);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt("tab", tab);
    }

    @Override protected void onRestoreInstanceState(Bundle state) {
        super.onRestoreInstanceState(state);
        tab = HomeSections.restored(state.getInt("tab", HomeSections.first()), gamesOnDevice());
        if (tabsShown()) draw();
    }

    /** The bottom bar (a phone) or the navigation rail (a wider window). */
    private AdaptiveNav nav;
    private android.widget.FrameLayout pageHost;
    private ScrollView page;

    private void selectTab(int index, int direction) {
        int next = Math.max(0, Math.min(TABS.length - 1, index));
        if (next == tab || pageHost == null) return;
        tab = next;
        fillTabs();
        fillTopBar();
        if (nav != null) nav.view().announceForAccessibility(TABS[tab]);
        // A quick second swipe: drop whatever is still sliding out before starting the next.
        for (int i = pageHost.getChildCount() - 1; i >= 0; i--) {
            View child = pageHost.getChildAt(i);
            if (child != page) {
                child.animate().cancel();
                pageHost.removeViewAt(i);
            }
        }
        ScrollView leaving = page;
        page = buildPage();
        pageHost.addView(page);
        // Games is drawn from the last answer and asked again: a game placed or removed elsewhere shows.
        if (tab == HomeSections.GAMES && gamesAnswer != null) loadGames();
        if (leaving == null || direction == 0) {
            if (leaving != null) pageHost.removeView(leaving);
            return;
        }
        // Both pages move: the old one out the way the finger went, the new one in behind it.
        int width = pageHost.getWidth() > 0 ? pageHost.getWidth() : getResources().getDisplayMetrics().widthPixels;
        android.view.animation.Interpolator ease = Motion.standard();
        page.setTranslationX(direction * width);
        page.animate().translationX(0).setDuration(Motion.MOVE_MS).setInterpolator(ease).start();
        leaving.animate().translationX(-direction * width).setDuration(Motion.MOVE_MS).setInterpolator(ease)
                .withEndAction(() -> pageHost.removeView(leaving)).start();
    }

    /**
     * The navigation (design sweep D2; design system 2026-11-28): Play, Capture, Connect,
     * Services (and Games after Play on a device with games), each an icon and its name, as a
     * bottom bar on a phone and a navigation rail from 600 dp up (shell-kit AdaptiveNav). The
     * selected one is ink with a soft indicator behind its icon; the others are muted.
     */
    private void fillTabs() {
        if (nav == null) return;
        final boolean games = gamesOnDevice();
        List<AdaptiveNav.Destination> destinations = new ArrayList<>();
        for (int section : HomeSections.order(games)) {
            destinations.add(new AdaptiveNav.Destination(section, TABS[section], navIcon(section)));
        }
        nav.show(destinations, tab, d -> selectTab(d.key,
                HomeSections.position(d.key, games) > HomeSections.position(tab, games) ? 1 : -1));
    }

    private static int navIcon(int section) {
        switch (section) {
            case HomeSections.PLAY: return R.drawable.daylight_nav_play;
            case HomeSections.CAPTURE: return R.drawable.daylight_nav_capture;
            case HomeSections.CONNECT: return R.drawable.daylight_nav_connect;
            case HomeSections.GAMES: return R.drawable.daylight_nav_games;
            default: return R.drawable.daylight_nav_services;
        }
    }

    private LinearLayout topBar;

    /** The top bar: the section's name on the left, its actions on the right (Play: Search). */
    private void fillTopBar() {
        if (topBar == null) return;
        topBar.removeAllViews();
        TextView name = t.text(this, launcherPicker ? "Choose a shortcut" : TABS[tab], Type.TITLE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) name.setAccessibilityHeading(true); // API 28; the phone floor is 26
        if (!launcherPicker && (nav == null || !nav.rail())) {
            // The section's icon before its name (spec §13): the bottom bar's, 24 dp, muted.
            // A rail shows the same icon right beside it, so with a rail the name stands alone.
            ImageView icon = new ImageView(this);
            icon.setImageResource(navIcon(tab));
            icon.setImageTintList(android.content.res.ColorStateList.valueOf(t.inkMuted));
            icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(24), dp(24));
            ip.setMarginEnd(dp(12));
            topBar.addView(icon, ip);
        }
        topBar.addView(name, new LinearLayout.LayoutParams(0, -2, 1));
        if (!launcherPicker && tab == HomeSections.PLAY && getPackageManager().resolveActivity(new Intent().setClassName(this, BROWSE), 0) != null) {
            android.widget.ImageButton search = new android.widget.ImageButton(this);
            search.setImageResource(R.drawable.daylight_nav_search);
            search.setImageTintList(android.content.res.ColorStateList.valueOf(t.ink));
            search.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
            search.setContentDescription("Search");
            search.setTooltipText("Search");
            search.setOnClickListener(v -> openBrowse("search"));
            net.kckern.daylight.shellkit.UiTelemetry.tag(search, "play.search");
            topBar.addView(search, new LinearLayout.LayoutParams(dp(48), dp(48)));
        }
    }

    private void draw() {
        wc = WindowClass.of(this);
        // The section's column: the top bar, the page, the mini player.
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setBackgroundColor(t.background);
        // No "Daylight" header (design sweep D3): the top bar names the section and holds its actions.
        topBar = new LinearLayout(this);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setPaddingRelative(dp(wc.marginDp()), dp(Space.S), dp(Space.XS), dp(Space.XS));
        topBar.setMinimumHeight(dp(64));
        content.addView(topBar, new LinearLayout.LayoutParams(-1, -2));
        nav = tabsShown() ? new AdaptiveNav(this, t, wc, "home.nav.") : null;
        fillTopBar();
        pageHost = new android.widget.FrameLayout(this);
        pageHost.setBackgroundColor(t.background);
        content.addView(pageHost, new LinearLayout.LayoutParams(-1, 0, 1));
        if (!launcherPicker) {
            // The one mini player (shell-kit MiniPlayer), the same on every browse screen.
            if (mini == null) mini = net.kckern.daylight.shellkit.MiniPlayer.attach(this, "Home");
            View bar = mini.view();
            if (bar.getParent() instanceof ViewGroup) ((ViewGroup) bar.getParent()).removeView(bar);
            content.addView(bar, new LinearLayout.LayoutParams(-1, -2));
        }
        View root = content;
        if (nav != null) {
            fillTabs();
            LinearLayout frame = new LinearLayout(this);
            frame.setBackgroundColor(t.background);
            if (nav.rail()) {
                // A rail down the start edge (600 dp and up), the section beside it.
                frame.setOrientation(LinearLayout.HORIZONTAL);
                frame.addView(nav.view(), new LinearLayout.LayoutParams(nav.railWidthPx(), -1));
                frame.addView(content, new LinearLayout.LayoutParams(0, -1, 1));
            } else {
                // The bottom bar, under the mini player; it stays when the mini player slides away.
                frame.setOrientation(LinearLayout.VERTICAL);
                frame.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
                frame.addView(nav.view(), new LinearLayout.LayoutParams(-1, -2));
            }
            root = frame;
        }
        // The system's bar under a bottom bar takes its color; beside a rail, the page's.
        getWindow().setNavigationBarColor(nav != null && !nav.rail() ? t.surfaceContainer : t.background);
        setContentView(root);
        page = buildPage();
        pageHost.addView(page);
    }

    private net.kckern.daylight.shellkit.MiniPlayer mini;

    /** One page: the section the selected tab names, in its own scrolling view. */
    private ScrollView buildPage() {
        setupRows.clear();
        grid = null;
        shelfView = null;
        placementPanel = null;
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(t.background);
        column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        // Side margins by window class (16 dp on a phone, 24 dp wider); past 1440 dp the page
        // stops widening and is centred.
        int margin = dp(wc.marginDp());
        column.setPadding(margin, dp(Space.XS), margin, dp(Space.XL));
        // Shelves and flat lists reach into the margin (to the screen's edge on a phone).
        column.setClipToPadding(false);
        MaxWidthFrame bounded = new MaxWidthFrame(this, WindowClass.PAGE_MAX_DP + 2 * wc.marginDp());
        bounded.addView(column, new android.widget.FrameLayout.LayoutParams(-1, -2));
        android.widget.FrameLayout centre = new android.widget.FrameLayout(this);
        centre.addView(bounded, new android.widget.FrameLayout.LayoutParams(-1, -2, Gravity.CENTER_HORIZONTAL));
        scroll.addView(centre);
        // Services and Capture wait for their own answer; Play and Connect draw from this phone at once.
        boolean needsPages = launcherPicker || tab == 0, needsActions = launcherPicker || tab == 1;
        if ((needsPages && !pagesLoaded) || (needsActions && !actionsLoaded)) {
            String error = needsPages && !pagesLoaded ? pagesError : actionsError;
            String what = launcherPicker ? "shortcuts" : tab == 0 ? "services" : "capture shortcuts";
            column.addView(label(error != null ? error : "Loading " + what + "…", Type.BODY, t.ink));
            if (error != null && !error.equals(net.kckern.daylight.shellkit.PayloadReady.STARTING)) {
                row("Try again", "Try again", "open", "›", this::refresh);
            } else if (error != null) {
                column.addView(label("They show here once started up.", Type.LABEL, t.inkMuted));
            }
            return scroll;
        }
        if (!launcherPicker) {
            placementPanel = new LinearLayout(this);
            placementPanel.setOrientation(LinearLayout.VERTICAL);
            placementPanel.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            // A banner is read, not scanned: no wider than a readable line.
            column.addView(readable(placementPanel));
        }
        if (launcherPicker) {
            // The launcher's shortcut chooser is short: two sections on one page, no tabs.
            section("Services");
            addServices();
            section("Quick capture");
            addCapture();
            return scroll;
        }
        if (tab == 0) addServices();
        else if (tab == 1) addCapture();
        else if (tab == 2) addPlay();
        else if (tab == HomeSections.GAMES) addGames();
        else addConnections();
        drawPlacement();
        return scroll;
    }

    /**
     * The items whose pinned shortcut (pin-&lt;id&gt;) the launcher holds and has not had disabled:
     * Android's own list, as the Games tab reads it, so an icon taken off Home shows as Available
     * and one placed while no record was kept shows as on the home screen. Null when the list
     * cannot be read (the placement records stand in).
     */
    private java.util.Set<String> pinnedOnHome() {
        try {
            android.content.pm.ShortcutManager m = getSystemService(android.content.pm.ShortcutManager.class);
            if (m == null) return null;
            java.util.Set<String> out = new java.util.HashSet<>();
            for (android.content.pm.ShortcutInfo s : m.getPinnedShortcuts()) {
                String id = s.getId();
                if (s.isEnabled() && id.startsWith("pin-")) out.add(id.substring("pin-".length()));
            }
            return out;
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    /** Rows for items, with the ones already on the home screen grouped first when there are any. */
    private void addGrouped(List<JSONObject> items, java.util.function.Function<JSONObject, Runnable> addAction) {
        List<JSONObject> added = new ArrayList<>(), rest = new ArrayList<>();
        java.util.Set<String> pinned = pinnedOnHome();
        JSONArray onHomeIds = new JSONArray(), staleRecords = new JSONArray();
        for (JSONObject item : items) {
            String id = item.optString("id");
            boolean recorded = placements.isAdded(id);
            boolean onHome = pinned != null ? pinned.contains(id) : recorded;
            if (onHome) onHomeIds.put(id);
            if (pinned != null && recorded != onHome) staleRecords.put(id);
            (onHome ? added : rest).add(item);
        }
        placementEvent("home.on_home", new String[] {"tab", String.valueOf(tab),
                "source", pinned != null ? "android" : "records", "launcher", launcherPackage()},
                "ids", onHomeIds, "disagree", staleRecords);
        if (!added.isEmpty()) {
            section("On your home screen");
            for (JSONObject item : added) {
                row(item.optString("label"), "On your home screen", item.optString("icon"), "✓",
                        () -> showAddedSheet(item.optString("id"), item.optString("label")));
            }
            if (!rest.isEmpty()) section("Available");
        }
        for (JSONObject item : rest) {
            row(item.optString("label"), "Add to home screen", item.optString("icon"), "+", addAction.apply(item));
        }
    }

    /** What to do with something already on the home screen. */
    private void showAddedSheet(String id, String label) {
        placementEvent("placement.added_sheet", new String[] {"id", id});
        new Sheet(this).heading(label, "On your home screen")
                .note("To take it off, touch and hold its icon on Home and choose Remove. "
                        + "Can't find it? Add it again and Android puts another one on Home.")
                .button("Go to Home", Sheet.Style.PRIMARY, () -> {
                    placementEvent("placement.added_sheet.go_home", new String[] {"id", id});
                    startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                })
                .button("Add it again", Sheet.Style.TONAL, () -> {
                    placementEvent("placement.added_sheet.add_again", new String[] {"id", id});
                    confirmShortcut(id, label);
                })
                .show();
    }

    /** The launcher Home opens to (Apex, One UI Home): pins and widgets behave differently per launcher. */
    private String launcherPackage() {
        try {
            android.content.pm.ResolveInfo home = getPackageManager().resolveActivity(
                    new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
                    android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
            return home == null || home.activityInfo == null ? "" : home.activityInfo.packageName;
        } catch (RuntimeException unreadable) {
            return "";
        }
    }

    /** One placement event: string pairs, then optional name/array pairs. Never throws. */
    private static void placementEvent(String name, String[] pairs, Object... arrays) {
        try {
            JSONObject data = new JSONObject();
            for (int i = 0; i + 1 < pairs.length; i += 2) data.put(pairs[i], pairs[i + 1]);
            for (int i = 0; i + 1 < arrays.length; i += 2) data.put((String) arrays[i], arrays[i + 1]);
            UiTelemetry.event("Home", name, data);
        } catch (Exception ignored) {
            // Telemetry never stops a placement.
        }
    }

    private void addServices() {
        if (launcherPicker) {
            for (int i = 0; i < pages.length(); i++) {
                JSONObject page = pages.optJSONObject(i);
                if (page == null) continue;
                // This result goes to the caller. Only stable, unkeyed page bookmarks may leave the app.
                String id = page.optString("id");
                if (java.util.Arrays.asList("health", "home", "lifelog", "media").contains(id)) {
                    row(page.optString("label"), "Choose shortcut", page.optString("icon"), "›",
                            () -> returnLauncherShortcut(page));
                }
            }
            return;
        }
        // The one line of explanation the header used to give every tab: true of Services only.
        TextView why = label("Pages of the household site. Tap + to add one to your Android home screen.", Type.BODY, t.inkMuted);
        why.setPadding(0, dp(4), 0, dp(8));
        column.addView(why);
        List<JSONObject> items = new ArrayList<>();
        for (int i = 0; i < pages.length(); i++) {
            JSONObject page = pages.optJSONObject(i);
            if (page != null) items.add(page);
        }
        addGrouped(items, page -> () -> pinPage(page));
    }

    private static final String CAPTURE_STATUS = "net.kckern.daylight.cap.quickinput.shell.CaptureStatusActivity";

    /**
     * Capture status, reachable from the Capture tab (audit H16: the confirmation pointed to
     * a screen nothing opened), with its counts: "1 needs attention · 2 waiting to send · 3
     * sent". The counts are the payload's capture rows for the bound account (quick-input's
     * CaptureScope, by name: widgets does not link quick-input).
     */
    private void addCaptureStatus() {
        if (getPackageManager().resolveActivity(new Intent().setClassName(this, CAPTURE_STATUS), 0) == null) return;
        TextView counts = flatRow("Capture status", "Checking your captures…", "open", "›", () -> {
            Intent open = new Intent().setClassName(this, CAPTURE_STATUS);
            String owner = captureOwner();
            if (owner != null) open.putExtra("capture-owner", owner);
            try { startActivity(open); } catch (RuntimeException absent) { toast("Capture status is not in this build"); }
        });
        if (counts == null) return;
        worker.execute(() -> {
            String line;
            String owner = captureOwner();
            if (owner == null) {
                line = "Quick inputs aren't set up on this phone yet";
            } else {
                try {
                    JSONObject reply = new JSONObject(net.kckern.daylight.api.PayloadPort.named("inputs")
                            .call(new JSONObject().put("op", "status").put("owner", owner).toString(), 4_000));
                    line = reply.optBoolean("ok") ? CaptureCounts.line(reply.optJSONArray("inputs")) : "Open to see your captures";
                } catch (Exception notNow) {
                    line = net.kckern.daylight.shellkit.PayloadReady.now("inputs").ready()
                            ? "Open to see your captures" : net.kckern.daylight.shellkit.PayloadReady.STARTING;
                }
            }
            String shown = line;
            runOnUiThread(() -> {
                counts.setText(shown);
                if (counts.getParent() != null && counts.getParent().getParent() instanceof ListItem) {
                    ((ListItem) counts.getParent().getParent()).describe("Capture status, " + shown);
                }
            });
        });
    }

    /** The bound capture account (quick-input's CaptureScope.current()), or null. */
    private static String captureOwner() {
        try {
            Object k = Class.forName("net.kckern.daylight.cap.quickinput.shell.CaptureScope").getMethod("current").invoke(null);
            return k instanceof String ? (String) k : null;
        } catch (ReflectiveOperationException | RuntimeException absent) { return null; }
    }

    private void addCapture() {
        if (!launcherPicker) addCaptureStatus();
        List<JSONObject> items = new ArrayList<>();
        for (int i = 0; i < configuredActions.length(); i++) {
            JSONObject action = configuredActions.optJSONObject(i);
            if (action == null || !("INPUT".equals(action.optString("kind")) || "meal-barcode".equals(action.optString("id")))) continue;
            if (launcherPicker) {
                if (!LauncherCaptureShortcut.supports(action.optString("id"))) continue;
                row(action.optString("label"), "Choose shortcut", action.optString("icon"), "›",
                        () -> returnCaptureShortcut(action));
            } else {
                items.add(action);
            }
        }
        if (!launcherPicker) addGrouped(items, action -> () -> confirmShortcut(action.optString("id"), action.optString("label")));
    }


    // ── Games ─────────────────────────────────────────────────────────────────

    private static final String GAMES_PORT = "phone-games";
    /** The payload's last answer for the Games tab (the library and each game's state), or null. */
    private JSONObject gamesAnswer;
    private boolean gamesLoading, gamesRetryArmed;
    private String gamesError;
    /** Games whose download was started here: when one finishes, Android is asked to place it. */
    private final java.util.Set<String> pinWhenDone = new java.util.HashSet<>();
    /** Each game's row (its tag is the cue), for the download's progress without a redraw. */
    private final java.util.Map<String, View> gameRows = new java.util.HashMap<>();
    private final java.util.Map<String, TextView> gameLines = new java.util.HashMap<>();
    private final java.util.Map<String, JSONObject> gameJobs = new java.util.HashMap<>();
    private final Runnable gamePoll = this::pollGames;
    private final java.util.Map<String, android.graphics.Bitmap> localCovers = new java.util.HashMap<>();

    /** Asks the payload for the library; the tab draws the last answer meanwhile. */
    private void loadGames() {
        if (gamesLoading) return;
        gamesLoading = true;
        if (gamesAnswer == null) {
            try {
                String kept = getSharedPreferences("daylight.home", MODE_PRIVATE).getString("games", null);
                if (kept != null) gamesAnswer = new JSONObject(kept);
            } catch (Exception unreadable) { /* asked afresh */ }
        }
        call(GAMES_PORT, request("list").toString(), answer -> {
            gamesLoading = false;
            gamesError = null;
            gamesAnswer = answer;
            getSharedPreferences("daylight.home", MODE_PRIVATE).edit().putString("games", answer.toString()).apply();
            takeJobs(answer.optJSONArray("jobs"));
            if (tab == HomeSections.GAMES && playlistScreen == null) rebuildPage();
            schedulePoll();
        }, message -> {
            gamesLoading = false;
            gamesError = message;
            if (tab == HomeSections.GAMES && playlistScreen == null) rebuildPage();
            if (net.kckern.daylight.shellkit.PayloadReady.STARTING.equals(message)) retryGamesWhenAttached();
        });
    }

    /** Daylight was still starting: the list is asked again the moment it is up. One wait at a time. */
    private void retryGamesWhenAttached() {
        if (gamesRetryArmed) return;
        gamesRetryArmed = true;
        new Thread(() -> {
            boolean attached = PayloadPort.named(GAMES_PORT).awaitReady(10 * 60_000L);
            runOnUiThread(() -> {
                gamesRetryArmed = false;
                if (attached && !isDestroyed() && !isFinishing()) loadGames();
            });
        }, "Daylight-games-retry").start();
    }

    /**
     * The Games tab: the household's game library on the systems RetroArch here can start,
     * grouped by system, each with its cover. A game on the home screen has ✓; a downloaded
     * one is placed again with a tap; any other downloads with + and is then placed, with
     * Android's own Add dialog as the confirmation. The game: lines of the device's settings
     * are listed in their system too. A long press offers Play now and Remove.
     */
    private void addGames() {
        gameLines.clear();
        gameRows.clear();
        if (gamesAnswer == null) {
            if (!gamesLoading && gamesError == null) loadGames();
            if (gamesAnswer == null && gamesError == null) {
                column.addView(label("Loading games…", Type.BODY, t.ink));
                return;
            }
        }
        if (gamesAnswer == null) {
            column.addView(label(gamesError, Type.BODY, t.ink));
            if (net.kckern.daylight.shellkit.PayloadReady.STARTING.equals(gamesError)) {
                column.addView(label("The games show here once it has started.", Type.LABEL, t.inkMuted));
            } else {
                row("Try again", "Try again", "open", "›", () -> { gamesError = null; loadGames(); rebuildPage(); });
            }
            return;
        }
        String offline = gamesAnswer.optString("offline", "");
        if (!offline.isEmpty()) {
            // The last list kept: downloaded games still play; new ones wait for home.
            column.addView(label(offline + ". This is the list from the last time home answered; "
                    + "downloaded games still play.", Type.LABEL, t.inkMuted));
            row("Try again", "Try again", "open", "›", this::loadGames);
        }
        addRunnerCard(gamesAnswer.optJSONObject("runner"));
        // System, in the payload's order, to its rows.
        java.util.LinkedHashMap<String, List<JSONObject>> bySystem = new java.util.LinkedHashMap<>();
        java.util.Map<String, String> systemNames = new java.util.HashMap<>();
        for (String key : new String[] { "games", "configured" }) {
            JSONArray list = gamesAnswer.optJSONArray(key);
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject g = list.optJSONObject(i);
                if (g == null) continue;
                String system = g.optString("system");
                if (!bySystem.containsKey(system)) bySystem.put(system, new ArrayList<>());
                bySystem.get(system).add(g);
                systemNames.put(system, g.optString("systemLabel", system));
            }
        }
        if (bySystem.isEmpty()) {
            column.addView(label("Home's game library has no games for this device's systems yet.", Type.BODY, t.ink));
            return;
        }
        // One shelf: a console with a row of games keeps its own rows; the smaller ones share
        // rows at the end (shell-kit ShelfMath), so a console with one game does not take a row.
        net.kckern.daylight.shellkit.SystemShelf shelf = new net.kckern.daylight.shellkit.SystemShelf(this, 76, 8).gutter(Space.S).divider(t.outline);
        for (java.util.Map.Entry<String, List<JSONObject>> group : bySystem.entrySet()) {
            List<JSONObject> rows = new ArrayList<>(group.getValue());
            // On the home screen first, then downloaded, then the rest of the library.
            java.util.Collections.sort(rows, (a, b) -> gameRank(a) - gameRank(b));
            List<View> tiles = new ArrayList<>();
            for (JSONObject g : rows) tiles.add(gameTile(g));
            double aspect = rows.isEmpty() ? 1.0 : rows.get(0).optDouble("coverAspect", 1.0);
            shelf.addGroup(systemHeading(systemNames.get(group.getKey())), tiles, net.kckern.daylight.shellkit.ShelfMath.shape(aspect));
        }
        grid = null;
        column.addView(shelf, new LinearLayout.LayoutParams(-1, -2));
        TextView foot = label("Games play in RetroArch. A downloaded game stays on this device until you remove it: "
                + "touch and hold it.", Type.LABEL, t.inkMuted);
        foot.setPadding(0, dp(Space.XL), 0, 0);
        column.addView(foot);
    }

    /** The payload's job id for the emulator app's download (GameShelf.RUNNER_JOB). */
    private static final String RUNNER_JOB = "runner";
    private static final String INSTALLER = "net.kckern.daylight.cap.onetap.shell.EmulatorInstallActivity";
    /** The emulator app's download was started here: when it finishes, Android's installer is asked. */
    private boolean installRunnerWhenDone;
    /** The download's last drawn 5% step, so the page is rebuilt twenty times, not every poll. */
    private int runnerStep = -1;

    /**
     * Where the emulator (RetroArch) is not installed: what home offers for this device and an
     * Install row. The download runs in the payload; Android's own installer confirms it.
     */
    private void addRunnerCard(JSONObject runner) {
        if (runner == null || runner.optBoolean("installed", true)) return;
        String name = runner.optString("label", "RetroArch");
        JSONObject offer = runner.optJSONObject("offer");
        JSONObject job = gameJobs.get(RUNNER_JOB);
        if (offer == null) {
            column.addView(label("Games play in " + name + ", which is not installed. Home has no copy for this device yet.", Type.BODY, t.ink));
            return;
        }
        long bytes = offer.optLong("bytes", -1);
        String size = bytes > 0 ? " (" + Math.round(bytes / 1048576.0) + " MB)" : "";
        column.addView(label("Games play in " + name + ", which is not installed yet.", Type.BODY, t.ink));
        if (job != null && "downloading".equals(job.optString("state"))) {
            long total = job.optLong("total", -1), got = job.optLong("bytes", 0);
            column.addView(label("Downloading " + name + (total > 0 ? " · " + (got * 100 / total) + "%" : "…"), Type.LABEL, t.inkMuted));
            return;
        }
        row("Install " + name + size, "Install " + name, "game", "›", () -> {
            installRunnerWhenDone = true;
            call(GAMES_PORT, request("install-runner").toString(), started -> {
                toast("Downloading " + name + " from home");
                // Known as waiting until the first status, so the poll runs.
                try { gameJobs.put(RUNNER_JOB, new JSONObject().put("id", RUNNER_JOB).put("label", name).put("state", "waiting")); }
                catch (org.json.JSONException impossible) { /* a literal */ }
                rebuildPage();
                schedulePoll();
            }, message -> toast(message));
        });
    }

    /** Hands the downloaded emulator app to the shell's installer (Android asks the owner). */
    private void installRunner(String file) {
        try {
            startActivity(new Intent().setClassName(this, INSTALLER).putExtra("file", file));
        } catch (RuntimeException missing) {
            toast("This build cannot install apps");
        }
    }

    private static int gameRank(JSONObject g) {
        switch (g.optString("state")) {
            case "home": return 0;
            case "downloaded": case "set-up": return 1;
            default: return 2;
        }
    }

    /**
     * One game as a tile for the games shelf (shell-kit SystemShelf: four across a phone, eight
     * on the tablet): the box art whole in a frame of the system's box shape (fitted, never cropped or stretched),
     * the title under it (and a download's progress or failure), the ✓, › or + in the art's corner. Its tag is the
     * cue and its line is kept, so a download's progress updates it in place.
     */
    private View gameTile(JSONObject g) {
        final String id = g.optString("id");
        final String title = g.optString("title", g.optString("label"));
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setPadding(dp(Space.XS), dp(Space.XS), dp(Space.XS), dp(Space.S));
        tile.setBackground(t.pressable(t.round(t.surface, Radius.MEDIUM)));
        tile.setFocusable(true);
        tile.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(Button.class.getName());
            }
        });
        // A frame the width of the tile in the system's box shape (the library's coverAspect:
        // a Super Nintendo box is wide, a Genesis box tall), so every tile of a system is the
        // same height and the cover fills it; FIT_CENTER keeps an odd one whole, never cropped.
        final double boxAspect = Math.max(0.6, Math.min(1.6, g.optDouble("coverAspect", 1.0)));
        android.widget.FrameLayout art = new android.widget.FrameLayout(this) {
            @Override protected void onMeasure(int w, int h) {
                int width = View.MeasureSpec.getSize(w);
                super.onMeasure(w, View.MeasureSpec.makeMeasureSpec((int) Math.round(width / boxAspect), View.MeasureSpec.EXACTLY));
            }
        };
        ImageView cover = new ImageView(this);
        cover.setScaleType(ImageView.ScaleType.FIT_CENTER);
        cover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        art.addView(cover, new android.widget.FrameLayout.LayoutParams(-1, -1));
        TextView cue = PlaylistPicker.glyph(this, "", 16, t.ink);
        cue.setGravity(Gravity.CENTER);
        cue.setBackground(DaylightTheme.round(t.surfaceVariant, dp(12)));
        cue.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        android.widget.FrameLayout.LayoutParams cp = new android.widget.FrameLayout.LayoutParams(dp(24), dp(24), Gravity.TOP | Gravity.END);
        art.addView(cue, cp);
        tile.addView(art, new LinearLayout.LayoutParams(-1, -2));
        String artPath = g.optString("art", "");
        if (!artPath.isEmpty()) loadLocalCover(cover, artPath);
        else loadCover(cover, g.optString("cover", ""));
        TextView name = t.text(this, title, Type.CAPTION, t.ink, true);
        name.setMaxLines(2);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        name.setPadding(dp(Space.XS), dp(Space.XS), dp(Space.XS), 0);
        name.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        tile.addView(name);
        TextView line = label("", Type.CAPTION, t.inkMuted);
        line.setMaxLines(1);
        line.setEllipsize(android.text.TextUtils.TruncateAt.END);
        line.setPadding(dp(Space.XS), 0, dp(Space.XS), 0);
        line.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        tile.addView(line);
        tile.setTag(cue);
        gameRows.put(id, tile);
        gameLines.put(id, line);
        describeGame(g, line, cue, tile);
        tile.setOnClickListener(v -> tapGame(g));
        tile.setOnLongClickListener(v -> { gameSheet(g); return true; });
        net.kckern.daylight.shellkit.UiTelemetry.tag(tile, "games.tile");
        if (placementPanel != null) setupRows.add(tile);
        return tile;
    }

    /** A console's heading in the games shelf: a section title that may take two lines over a shared row. */
    private TextView systemHeading(String name) {
        TextView heading = label(name, Type.TITLE, t.ink);
        heading.setMaxLines(2);
        heading.setEllipsize(android.text.TextUtils.TruncateAt.END);
        heading.setPadding(0, dp(Space.L), 0, dp(Space.S));
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        return heading;
    }

    /**
     * The tile's line and cue for a game's state and its download, if one runs: the short
     * wording a tile has room for, the full one for TalkBack.
     */
    private void describeGame(JSONObject g, TextView line, TextView cue, View row) {
        String id = g.optString("id");
        String state = g.optString("state");
        JSONObject job = gameJobs.get(id);
        String jobState = job == null ? "" : job.optString("state");
        String text, glyph;
        if ("waiting".equals(jobState) || "downloading".equals(jobState)) {
            long bytes = job.optLong("bytes"), total = job.optLong("total", -1);
            text = total > 0 ? "Downloading… " + Math.min(100, bytes * 100 / total) + "%"
                    : bytes > 0 ? "Downloading… " + (bytes / 1024) + " KB" : "Downloading…";
            glyph = "⋯";
        } else if ("failed".equals(jobState) && "available".equals(state)) {
            text = "Didn't download: " + job.optString("error", "something went wrong") + ". Tap to try again.";
            glyph = "+";
        } else if ("home".equals(state)) {
            text = "On your home screen";
            glyph = "✓";
        } else if ("downloaded".equals(state)) {
            text = "Downloaded · tap to put it on your home screen";
            glyph = "›";
        } else if ("set-up".equals(state)) {
            text = "Set up on this device · tap to put it on your home screen";
            glyph = "›";
        } else {
            text = "Tap to download and put it on your home screen";
            glyph = "+";
        }
        String spoken = text;
        String shown = shortGameLine(text);
        line.setText(shown);
        // A line only while something is happening: the +, › or ✓ on the art already says
        // whether the game is on offer, on this device or on the home screen.
        line.setVisibility(shown.isEmpty() ? View.GONE : View.VISIBLE);
        cue.setText(glyph);
        row.setContentDescription(g.optString("title", g.optString("label")) + ", " + spoken);
    }

    /**
     * A tile's line: a download's progress or failure, nothing otherwise (the cue on the art
     * shows the state; TalkBack and the game's sheet carry the full wording).
     */
    static String shortGameLine(String text) {
        if (text.startsWith("Downloading")) return text;
        if (text.startsWith("Didn't download")) return "Didn't download";
        return "";
    }

    private boolean downloading(String id) {
        JSONObject job = gameJobs.get(id);
        String s = job == null ? "" : job.optString("state");
        return "waiting".equals(s) || "downloading".equals(s);
    }

    private void tapGame(JSONObject g) {
        String id = g.optString("id");
        String label = g.optString("label", g.optString("title"));
        if (downloading(id)) { toast("Still downloading " + label + "…"); return; }
        switch (g.optString("state")) {
            case "home": gameSheet(g); return;
            case "downloaded": case "set-up": confirmShortcut(id, label); return;
            default: downloadGame(g);
        }
    }

    /** Starts the download; when it is done (and this screen still shows), Android is asked to place it. */
    private void downloadGame(JSONObject g) {
        String id = g.optString("id");
        pinWhenDone.add(id);
        JSONObject job = new JSONObject();
        try { job.put("id", id).put("state", "waiting"); } catch (org.json.JSONException impossible) { return; }
        gameJobs.put(id, job);
        redrawGameLine(id);
        call(GAMES_PORT, request("add", "system", g.optString("system"), "gameId", g.optString("gameId")).toString(),
                started -> schedulePoll(),
                message -> {
                    pinWhenDone.remove(id);
                    gameJobs.remove(id);
                    redrawGameLine(id);
                    toast(message);
                });
    }

    /** What else there is to do with a game: play it now, place it, or remove it from the tablet. */
    private void gameSheet(JSONObject g) {
        String id = g.optString("id");
        String label = g.optString("label", g.optString("title"));
        String state = g.optString("state");
        if ("available".equals(state)) { tapGame(g); return; }
        Sheet sheet = new Sheet(this).heading(g.optString("title", label),
                "home".equals(state) ? "On your home screen" : "set-up".equals(state) ? "Set up on this device" : "Downloaded");
        sheet.button("Play now", Sheet.Style.PRIMARY, () -> call(GAMES_PORT, request("play", "id", id).toString(), r -> { }));
        if ("home".equals(state)) {
            sheet.note("To take it off Home, touch and hold its icon and choose Remove.");
        } else {
            sheet.button("Put on home screen", Sheet.Style.TONAL, () -> confirmShortcut(id, label));
        }
        if (!"set-up".equals(state)) {
            sheet.button("Remove from this device", Sheet.Style.DANGER, () -> new Sheet(this)
                    .heading("Remove " + label + "?", "")
                    .note("Its file and cover are deleted from this device and its home screen icon stops working. "
                            + "It stays in home's library, so it can be downloaded again.")
                    .button("Remove", Sheet.Style.DANGER, () -> call(GAMES_PORT, request("remove", "id", id).toString(),
                            removed -> { toast(label + " was removed from this device"); loadGames(); }))
                    .button("Keep it", Sheet.Style.TONAL, () -> { })
                    .show());
        }
        sheet.show();
    }

    /** Polls the downloads while any runs and this screen is up; a finished one is placed. */
    private void schedulePoll() {
        timer.removeCallbacks(gamePoll);
        boolean running = false;
        for (String id : gameJobs.keySet()) running |= downloading(id);
        if (running && observingPlacement) timer.postDelayed(gamePoll, 600);
    }

    private void pollGames() {
        call(GAMES_PORT, request("status").toString(), answer -> {
            List<String> finished = takeJobs(answer.optJSONArray("jobs"));
            for (String id : new ArrayList<>(gameLines.keySet())) redrawGameLine(id);
            // The emulator card's progress line is part of the page, not a game row.
            if (downloading(RUNNER_JOB) && tab == HomeSections.GAMES && playlistScreen == null) {
                JSONObject j = gameJobs.get(RUNNER_JOB);
                long total = j.optLong("total", -1);
                int pct = total > 0 ? (int) (j.optLong("bytes", 0) * 20 / total) : 0;   // in 5% steps
                if (pct != runnerStep) { runnerStep = pct; rebuildPage(); }
            }
            if (!finished.isEmpty()) loadGames();
            schedulePoll();
        }, message -> schedulePoll());
    }

    /** Records the payload's jobs; answers the ids whose download finished since the last answer. */
    private List<String> takeJobs(JSONArray jobs) {
        List<String> finished = new ArrayList<>();
        for (int i = 0; jobs != null && i < jobs.length(); i++) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null) continue;
            String id = job.optString("id");
            boolean was = downloading(id);
            gameJobs.put(id, job);
            String now = job.optString("state");
            if (!was || !("done".equals(now) || "failed".equals(now))) continue;
            finished.add(id);
            if (RUNNER_JOB.equals(id)) {
                if ("done".equals(now) && installRunnerWhenDone) {
                    installRunnerWhenDone = false;
                    installRunner(job.optString("file"));
                } else if ("failed".equals(now)) {
                    installRunnerWhenDone = false;
                    toast(job.optString("label") + " didn't download: " + job.optString("error"));
                }
                continue;
            }
            if ("done".equals(now) && pinWhenDone.remove(id)) {
                // Android's own dialog asks; the row shows ✓ once it is placed.
                if (observingPlacement) confirmShortcut(id, job.optString("label"));
            } else if ("failed".equals(now)) {
                pinWhenDone.remove(id);
                toast(job.optString("label") + " didn't download: " + job.optString("error"));
            }
        }
        return finished;
    }

    private void redrawGameLine(String id) {
        View row = gameRows.get(id);
        TextView line = gameLines.get(id);
        JSONObject g = gamesAnswer == null ? null : findGame(id);
        if (row != null && line != null && g != null && row.getTag() instanceof TextView) {
            describeGame(g, line, (TextView) row.getTag(), row);
        }
    }

    private JSONObject findGame(String id) {
        for (String key : new String[] { "games", "configured" }) {
            JSONArray list = gamesAnswer.optJSONArray(key);
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject g = list.optJSONObject(i);
                if (g != null && id.equals(g.optString("id"))) return g;
            }
        }
        return null;
    }

    /** A downloaded game's cover, from this app's own files folder, decoded off the main thread. */
    private void loadLocalCover(ImageView into, String path) {
        into.setTag(path);
        android.graphics.Bitmap hit = localCovers.get(path);
        if (hit != null) { into.setImageBitmap(hit); return; }
        artworkWorker.execute(() -> {
            android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            android.graphics.BitmapFactory.decodeFile(path, bounds);
            android.graphics.BitmapFactory.Options opts = new android.graphics.BitmapFactory.Options();
            opts.inSampleSize = 1;
            while (Math.max(bounds.outWidth, bounds.outHeight) / (opts.inSampleSize * 2) >= 240) opts.inSampleSize *= 2;
            android.graphics.Bitmap b = android.graphics.BitmapFactory.decodeFile(path, opts);
            if (b == null) return;
            runOnUiThread(() -> {
                localCovers.put(path, b);
                if (!isDestroyed() && path.equals(into.getTag())) into.setImageBitmap(b);
            });
        });
    }

    /** Whether this device has game actions: this run's answer, else the last one kept. */
    /**
     * The Games tab is there where games can be played: RetroArch is installed, or a game:
     * line is configured. Never only "a game: line", which hid the tab on a tablet whose games
     * all come from the library (the tab is where the first one is downloaded).
     */
    private boolean gamesOnDevice() {
        if (retroArchInstalled == null) {
            retroArchInstalled = false;
            for (String pkg : RETROARCH) {
                try {
                    getPackageManager().getPackageInfo(pkg, 0);
                    retroArchInstalled = true;
                    break;
                } catch (android.content.pm.PackageManager.NameNotFoundException absent) { /* the next */ }
            }
        }
        if (retroArchInstalled) return true;
        // A build that packs game cores (device file gameCores) is made to play games: the tab
        // is where RetroArch is installed from.
        if (packsGameCores()) return true;
        JSONArray actions = configuredActions;
        if (actions.length() == 0) {
            try {
                actions = new JSONArray(getSharedPreferences("daylight.home", MODE_PRIVATE).getString("actions", "[]"));
            } catch (Exception unreadable) { return false; }
        }
        for (int i = 0; i < actions.length(); i++) {
            JSONObject a = actions.optJSONObject(i);
            if (a != null && "GAME".equals(a.optString("kind"))) return true;
        }
        return false;
    }

    /** The RetroArch builds the game actions start (RetroArchGame.PACKAGES in the payload). */
    private static final String[] RETROARCH = { "com.retroarch.ra32", "com.retroarch.aarch64" };
    private boolean packsGameCores() {
        String dir = getApplicationInfo().nativeLibraryDir;
        String[] names = dir == null ? null : new java.io.File(dir).list();
        for (int i = 0; names != null && i < names.length; i++) if (names[i].endsWith("_libretro_android.so")) return true;
        return false;
    }

    /** Asked once per activity: installing RetroArch while the app is open shows on the next open. */
    private Boolean retroArchInstalled;

    private static final String BROWSE = "net.kckern.daylight.cap.mediaservice.shell.BrowseActivity";

    /** The search field at the top of the Play tab: a fixed-height box that opens the search. */
    private void openBrowse(String mode) {
        try { startActivity(new Intent().setClassName(this, BROWSE).putExtra("mode", mode)); }
        catch (RuntimeException absent) { toast("Not available in this build"); }
    }

    private void addPlay() {
        // The player screen is media-service's (installed code in another capability), so
        // it is named, and offered only in a build that has it.
        Intent nowPlaying = new Intent().setClassName(this, NOW_PLAYING);
        boolean player = getPackageManager().resolveActivity(nowPlaying, 0) != null;
        // Not a library to browse: what this phone is in the middle of, and the playlists
        // already chosen (Drive, widgets, Driving Radio), each one tap from playing here.
        if (player) {
            LinearLayout continuing = new LinearLayout(this);
            continuing.setOrientation(LinearLayout.VERTICAL);
            // Edge to edge: the shelf scrolls to the screen's edges and insets its own content.
            LinearLayout.LayoutParams edge = new LinearLayout.LayoutParams(-1, -2);
            edge.setMarginStart(-dp(wc.marginDp()));
            edge.setMarginEnd(-dp(wc.marginDp()));
            column.addView(continuing, edge);
            continueBox = continuing;
            loadContinue(continuing);
            // Continue watching: films and episodes, under Continue listening (never in it).
            LinearLayout watching = new LinearLayout(this);
            watching.setOrientation(LinearLayout.VERTICAL);
            column.addView(watching);
            watchingBox = watching;
            loadWatching(watching);
            addKept();
            java.util.List<DrivingRadioSettings.Staple> mine = new DrivingRadioSettings(this).staged();
            if (!mine.isEmpty()) {
                section("Your playlists");
                playlistTiles(mine);
            }
            flatRow("Browse library", "Audiobooks, music, playlists, talks", "play", "›", () -> openBrowse("library"));
            section("Player");
            flatRow("Now playing", "Control this phone or a screen", "play", "›", () -> {
                // What plays now, where: Now playing opens on it (and draws it at once) rather than the last target.
                Intent open = new Intent(nowPlaying).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                NowPlayingNote.Entry e = NowPlayingNote.current();
                if (e != null) open.putExtra("target", e.target).putExtra("targetName", e.targetName);
                startActivity(open);
            });
        }
        flatRow("Drive playlists", "The playlists on the car's Drive tab", "play", "›", this::showMediaChoices);
        flatRow("Driving Radio", "Set the default and day rules", "play", "›", this::showDrivingRadio);
        if (!canPinWidgets()) {
            flatRow("Widget on Home", "How to put a playlist on your home screen", "open", "›",
                    () -> showManualWidgetPlacement(null));
        }
    }

    /**
     * "On this phone": the collections kept for listening without a network (media-service's
     * downloads, read from shell-kit's KeptIndex), with how far each download is and the room
     * they take against the cap. A tap plays a collection here. Redrawn every few seconds
     * while something is still downloading.
     */
    private LinearLayout keptBox, continueBox, watchingBox;
    private final Runnable keptTick = this::fillKept;

    /** Each second the keep store publishes live bytes: the downloading cards redraw their words, bar and Retry, nothing else. */
    private void redrawLive() {
        if (keptCards == null) return;
        for (int i = 0; i < keptCards.getChildCount(); i++) {
            View card = keptCards.getChildAt(i);
            Object k = card.getTag(R.id.daylight_home_kept);
            if (card.getTag() instanceof KeptCard && k instanceof JSONObject) bindKeptCard(card, (JSONObject) k);
        }
    }

    private final Runnable liveRedraw = this::redrawLive;

    private void addKept() {
        keptBox = new LinearLayout(this);
        keptBox.setOrientation(LinearLayout.VERTICAL);
        grid = null;
        // A list of downloads with their progress: no wider than a readable line on a tablet.
        column.addView(readable(keptBox));
        keptHead = null;
        keptShown = null;
        fillKept();
    }

    /** The parts of "On this phone" a refresh updates in place. */
    private LinearLayout keptHead, keptCards;
    private TextView keptRoom, keptOver;
    private net.kckern.daylight.shellkit.KeyedRows<JSONObject> keptRows;
    /** What the section shows now (the index and the room line): the same again redraws nothing. */
    private String keptShown;

    /**
     * Refreshes "On this phone" in place: the heading and room line keep their views, cards
     * are kept by content id and only their words, progress and Retry change, and an index
     * equal to the one shown touches nothing. A press on a card survives the refresh.
     */
    private void fillKept() {
        timer.removeCallbacks(keptTick);
        if (keptBox == null || !onPage(keptBox) || isFinishing()) return;
        java.util.List<JSONObject> index = net.kckern.daylight.shellkit.KeptIndex.read(getFilesDir());
        long cap = net.kckern.daylight.shellkit.KeptIndex.capMb(getFilesDir());
        long used = net.kckern.daylight.shellkit.KeptIndex.usedBytes(index);
        long free = freeOnPhone();
        // "1.2 GB kept · 4 GB limit · 15 GB free on phone": room visible before it is a problem.
        String room = net.kckern.daylight.shellkit.KeptIndex.roomLine(used, cap, free);
        String over = net.kckern.daylight.shellkit.KeptIndex.overLine(
                net.kckern.daylight.shellkit.KeptIndex.effectiveLimitBytes(cap, free, used), used);
        net.kckern.daylight.shellkit.KeptIndex.largestFirst(index);
        boolean busy = false;
        for (JSONObject k : index) if (net.kckern.daylight.shellkit.KeptIndex.changing(k.optString("state"))) busy = true;
        // The first three blocks (a kept artist or author is one block, its first units under
        // it; spec §3.11); the rest on On this phone.
        java.util.List<JSONObject> first = net.kckern.daylight.shellkit.KeptGroups.firstBlocks(
                net.kckern.daylight.shellkit.KeptGroups.rows(index), 3, 3);
        // Moving, checking, queued or removing: refreshed every 3 s; waiting: every 30 s (a network or room may come).
        // The live bytes come through LiveDownloads (liveRedraw), not from this poll.
        if (busy) timer.postDelayed(keptTick, 3000);
        else if (!index.isEmpty()) timer.postDelayed(keptTick, 30_000);
        String shown = first + "|" + room + "|" + over + "|" + index.isEmpty();
        if (shown.equals(keptShown)) return;
        keptShown = shown;
        if (index.isEmpty()) {
            keptBox.removeAllViews();
            keptHead = null;
            return;
        }
        if (keptHead == null) {
            keptBox.removeAllViews();
            keptHead = new LinearLayout(this);
            keptHead.setOrientation(LinearLayout.VERTICAL);
            TextView heading = label("On this phone", Type.TITLE, t.ink);
            heading.setPadding(0, dp(10), 0, dp(2));
            keptHead.addView(heading);
            keptRoom = label("", Type.LABEL, t.inkMuted);
            keptHead.addView(keptRoom);
            keptOver = label("", Type.LABEL, t.attention);
            keptHead.addView(keptOver);
            keptBox.addView(keptHead);
            keptCards = new LinearLayout(this);
            keptCards.setOrientation(LinearLayout.VERTICAL);
            keptBox.addView(keptCards);
            keptRows = new net.kckern.daylight.shellkit.KeyedRows<>(keptCards, new net.kckern.daylight.shellkit.KeyedRows.Rows<JSONObject>() {
                @Override public String key(JSONObject k) { return net.kckern.daylight.shellkit.KeptGroups.key(k); }
                @Override public String signature(JSONObject k) { return k.toString(); }
                @Override public View create(JSONObject k) { return keptCard(k); }
                @Override public View update(View card, JSONObject k) { bindKeptCard(card, k); return card; }
            });
            TextView manage = label("Manage downloads ›", Type.LABEL, t.inkMuted);
            manage.setPadding(dp(4), dp(10), dp(4), dp(6));
            manage.setContentDescription("Manage downloads: everything kept on this phone");
            net.kckern.daylight.shellkit.UiTelemetry.tag(manage, "play.kept.manage");
            manage.setOnClickListener(v -> openDownloads(null));
            keptBox.addView(manage);
        }
        keptRoom.setText(room);
        keptOver.setText(over);
        keptOver.setVisibility(over.isEmpty() ? View.GONE : View.VISIBLE);
        keptRows.show(first);
    }

    /** A kept card's views, so a refresh changes its words and buttons without a new view. */
    private static final class KeptCard {
        ImageView cover;
        TextView name, sub, retry, side;
        /** The item's progress inside its card while it downloads: filled, or sliding when its length is unknown. */
        android.widget.ProgressBar bar;
    }

    private static boolean keptGroupRow(JSONObject k) {
        return net.kckern.daylight.shellkit.KeptGroups.GROUP.equals(k.optString(net.kckern.daylight.shellkit.KeptGroups.ROW));
    }

    private static boolean keptUnitRow(JSONObject k) {
        return net.kckern.daylight.shellkit.KeptGroups.UNIT.equals(k.optString(net.kckern.daylight.shellkit.KeptGroups.ROW));
    }

    /** A kept group's ⋮: Choose… (its sheet, on On this phone) and Remove all of <name> (confirmed). */
    private void keptGroupMenu(View anchor, JSONObject g) {
        JSONObject grp = g.optJSONObject("group");
        String gid = grp == null ? "" : grp.optString("id"), title = g.optString("title");
        net.kckern.daylight.shellkit.ItemSheet.of(this, "Home")
                .heading(title, net.kckern.daylight.shellkit.KeptGroups.line(g))
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_tune, "Choose…", () -> {
                    Intent i = new Intent().setClassName(this, DOWNLOADS).putExtra("choose", gid)
                            .putExtra("chooseKind", g.optString("kind")).putExtra("chooseTitle", title);
                    try { startActivity(i); } catch (RuntimeException absent) { toast("Downloads are not in this build"); }
                })
                .destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_delete, "Remove all of " + title, () ->
                    new AlertDialog.Builder(this, DaylightTheme.alert()).setTitle("Remove all of " + title + "?")
                            .setMessage(net.kckern.daylight.shellkit.KeptGroups.line(g) + ". Anything also kept on its own stays.")
                            .setPositiveButton("Remove", (dlg, w) -> { keepJob("group-remove", gid); toast("Removing " + title); })
                            .setNegativeButton("Cancel", null).show())
                .show();
    }

    private View keptCard(JSONObject k) {
        KeptCard h = new KeptCard();
        LinearLayout card = new LinearLayout(this);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setMinimumHeight(dp(72));
        card.setPadding(0, dp(8), 0, dp(8));
        card.setBackground(t.pressable(null));
        h.cover = new ImageView(this);
        h.cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        net.kckern.daylight.shellkit.CoverGlyph.behind(h.cover, t, net.kckern.daylight.shellkit.CoverGlyph.Kind.ALBUM, dp(56), t.radius(Radius.SMALL));
        card.addView(h.cover, new LinearLayout.LayoutParams(dp(56), dp(56)));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPadding(dp(12), 0, 0, 0);
        h.name = t.listTitle(this, "");
        h.name.setMaxLines(2);
        h.name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(h.name);
        h.sub = label("", Type.LABEL, t.inkMuted);
        h.sub.setMaxLines(1);
        h.sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(h.sub);
        h.bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        h.bar.setMax(1000);
        h.bar.setProgressTintList(android.content.res.ColorStateList.valueOf(t.primary));
        h.bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(t.track));
        h.bar.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(t.primary));
        h.bar.setVisibility(View.GONE);
        h.bar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(-1, dp(3));
        barLp.topMargin = dp(6);
        words.addView(h.bar, barLp);
        card.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        // A group's ⋮, or a unit's Remove (an icon button); none on a lone item.
        h.side = label("", Type.TITLE, t.inkMuted);
        h.side.setGravity(Gravity.CENTER);
        h.side.setMinWidth(dp(48));
        h.side.setMinHeight(dp(48));
        h.side.setBackground(t.pressable(null));
        h.retry = label("Retry", Type.LABEL, t.ink);
        h.retry.setPadding(dp(12), dp(10), dp(4), dp(10));
        net.kckern.daylight.shellkit.UiTelemetry.tag(h.retry, "play.kept.retry");
        card.addView(h.retry);
        card.addView(h.side);
        net.kckern.daylight.shellkit.UiTelemetry.tag(card, "play.kept");
        // Long-press: the item sheet (Open on this phone, Remove).
        card.setOnLongClickListener(v -> {
            JSONObject k2 = (JSONObject) card.getTag(R.id.daylight_home_kept);
            if (k2 == null) { openDownloads(null); return true; }
            return keepMenu(card, "c:" + k2.optString("contentId"), k2.optString("contentId"), k2.optString("kind", "album"), k2.optString("title"), k2.optString("art"));
        });
        net.kckern.daylight.shellkit.MoreOptions.attach(card, () -> {
            JSONObject k2 = (JSONObject) card.getTag(R.id.daylight_home_kept);
            return k2 == null ? "" : k2.optString("title");
        }, () -> card.performLongClick());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(6);
        card.setLayoutParams(lp);
        card.setTag(h);
        bindKeptCard(card, k);
        return card;
    }

    /** Puts one kept collection's words, cover, Retry and tap on its card (new or refreshed). */
    private void bindKeptCard(View card, JSONObject k) {
        KeptCard h = (KeptCard) card.getTag();
        card.setTag(R.id.daylight_home_kept, k);
        String title = k.optString("title");
        boolean group = keptGroupRow(k), unit = keptUnitRow(k);
        String cid = k.optString("contentId");
        net.kckern.daylight.shellkit.LiveDownload live = group ? null : net.kckern.daylight.shellkit.LiveDownloads.get(cid);
        String line = group ? net.kckern.daylight.shellkit.KeptGroups.line(k)
                : net.kckern.daylight.shellkit.KeptIndex.describe(k, live);
        card.setPadding(unit ? dp(28) : dp(8), dp(8), dp(4), dp(8));
        h.side.setVisibility(group || unit ? View.VISIBLE : View.GONE);
        if (group) {
            h.side.setText("⋮");
            h.side.setContentDescription("More for " + title);
            h.side.setOnClickListener(v -> keptGroupMenu(v, k));
        } else if (unit) {
            h.side.setText("✕");
            h.side.setContentDescription("Remove " + title);
            h.side.setOnClickListener(v -> new AlertDialog.Builder(this, DaylightTheme.alert()).setTitle("Remove " + title + "?")
                    .setMessage("The rest of the group stays, and it is not kept again by itself.")
                    .setPositiveButton("Remove", (d, w) -> { keepJob("unit-remove", cid); toast("Removing " + title); })
                    .setNegativeButton("Cancel", null).show());
        }
        h.name.setText(title);
        h.sub.setText(line);
        loadCover(h.cover, k.optString("art"));
        // A bar inside the card while it downloads: filled, sliding while the length is unknown, standing still when stalled.
        if (live == null) h.bar.setVisibility(View.GONE);
        else {
            h.bar.setVisibility(View.VISIBLE);
            float f = live.fraction();
            boolean slides = f < 0 && !live.stalled();
            if (h.bar.isIndeterminate() != slides) h.bar.setIndeterminate(slides);
            if (!slides) h.bar.setProgress(Math.round(Math.max(0f, f) * 1000));
        }
        boolean stalled = live != null && live.stalled();
        boolean retryable = net.kckern.daylight.shellkit.KeptIndex.retryable(k) || stalled;
        h.retry.setVisibility(retryable ? View.VISIBLE : View.GONE);
        h.retry.setContentDescription("Retry " + title);
        // A stalled transfer is restarted (media-service's remedy); a failed track is fetched again.
        h.retry.setOnClickListener(v -> { keepJob(stalled ? "restart" : "retry", cid); toast("Trying again"); });
        card.setContentDescription(title + ". " + line);
        String id = "c:" + cid;
        // A group opens On this phone, where its units are; a part-kept collection plays too:
        // online it streams the rest; offline, what is here.
        if (group) card.setOnClickListener(v -> openDownloads(null));
        else if (k.optInt("total") > 0) card.setOnClickListener(v -> playHere(id, title, "", k.optString("art"), false));
        else card.setOnClickListener(v -> toast(line));
    }

    /**
     * Whether this phone has a network that reaches the internet now. ACCESS_NETWORK_STATE
     * comes from the base shell; without it this answers true (nothing is dimmed).
     */
    @android.annotation.SuppressLint("MissingPermission")
    private boolean online() {
        try {
            android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
            android.net.NetworkCapabilities c = cm == null ? null : cm.getNetworkCapabilities(cm.getActiveNetwork());
            return c != null && c.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (RuntimeException unknown) {
            return true;
        }
    }

    /**
     * Asks media-service's keeper (its KeepJob, so it runs whether or not the player is up)
     * to act on one kept collection. The job id is KeepJob.actionId's: one per action and
     * item, so two quick taps on two items are two jobs.
     */
    private void keepJob(String what, String contentId) {
        try {
            android.app.job.JobScheduler js = getSystemService(android.app.job.JobScheduler.class);
            android.os.PersistableBundle extras = new android.os.PersistableBundle();
            extras.putString("action", what);
            extras.putString("contentId", contentId);
            extras.putString("mediaId", "");
            int id = KEEP_ACTION_BASE + Math.floorMod((what + "|" + contentId).hashCode(), KEEP_ACTION_SLOTS);
            js.schedule(new android.app.job.JobInfo.Builder(id,
                    new android.content.ComponentName(getPackageName(), KEEP_JOB)).setOverrideDeadline(0).setExtras(extras).build());
            timer.postDelayed(keptTick, 1500);
        } catch (RuntimeException notScheduled) {
            toast("Could not do that now");
        }
    }

    /** On this phone (media-service's screen; widgets does not link media-service). {@code keepMediaId}: Keep this first. */
    private void openDownloads(String keepMediaId) {
        Intent i = new Intent().setClassName(this, DOWNLOADS);
        if (keepMediaId != null) i.putExtra("keep", keepMediaId);
        try { startActivity(i); } catch (RuntimeException absent) { toast("Downloads are not in this build"); }
    }

    /**
     * Keep, here: media-service's keep flow by name (widgets does not link it), with its inline
     * "Checking size of <title>… · Cancel"; On this phone opens only when the build lacks it.
     */
    private void keepHere(String mediaId, String title) {
        try {
            Class.forName("net.kckern.daylight.cap.mediaservice.shell.KeepEntry")
                    .getMethod("keep", android.app.Activity.class, String.class, String.class)
                    .invoke(null, this, mediaId, title == null ? "" : title);
        } catch (ReflectiveOperationException | RuntimeException older) {
            Intent i = new Intent().setClassName(this, DOWNLOADS).putExtra("keep", mediaId).putExtra("keepTitle", title);
            try { startActivity(i); } catch (RuntimeException absent) { toast("Downloads are not in this build"); }
        }
    }

    /** Long-press on something playable: Keep it on this phone, or see it there when it is kept. */
    private boolean keepMenu(View anchor, String mediaId, String contentId) {
        return keepMenu(anchor, mediaId, contentId, null, null, null);
    }

    /** Keep, or its state; and Open (the collection's page) when {@code openKind} is given: the item sheet (D17). */
    private boolean keepMenu(View anchor, String mediaId, String contentId, String openKind, String title, String art) {
        JSONObject kept = keptFor(contentId);
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "Home")
                .item(art, net.kckern.daylight.shellkit.CoverGlyph.of(openKind), title == null ? "" : title, "",
                        kept == null ? "" : net.kckern.daylight.shellkit.KeptIndex.describe(kept));
        if (openKind != null && mediaId.startsWith("c:")) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_open, "Open", () -> {
            net.kckern.daylight.shellkit.UiTelemetry.event("Browse", "browse.open_from_tile", new JSONObject());
            try {
                startActivity(new Intent().setClassName(this, BROWSE).putExtra("mode", "level").putExtra("parent", mediaId)
                        .putExtra("kind", openKind).putExtra("title", title == null ? "" : title).putExtra("art", art == null ? "" : art));
            } catch (RuntimeException absent) { toast("Not available in this build"); }
        });
        sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_play, "Play on this phone", () -> playHere(mediaId, title, "", art, false));
        if (kept == null) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_download, "Keep on this phone",
                () -> keepHere(mediaId, title));
        else {
            sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_on_phone, "On this phone", net.kckern.daylight.shellkit.KeptIndex.describe(kept), () -> {
                net.kckern.daylight.shellkit.UiTelemetry.event("Downloads", "keep.screen", new JSONObject());
                openDownloads(null);
            });
            sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_delete, "Remove from this phone", () -> keepJob("remove", contentId));
        }
        sheet.show();
        return true;
    }

    /** The kept collection holding {@code contentId} (itself or one of its tracks), or null. */
    private JSONObject keptFor(String contentId) {
        JSONObject kept = null;
        for (JSONObject k : net.kckern.daylight.shellkit.KeptIndex.read(getFilesDir())) {
            if (contentId.equals(k.optString("contentId"))) kept = k;
            org.json.JSONArray ids = k.optJSONArray("trackIds");
            for (int i = 0; ids != null && i < ids.length(); i++) if (contentId.equals(ids.optString(i))) kept = k;
        }
        return kept;
    }

    private long freeOnPhone() {
        try { return new android.os.StatFs(getFilesDir().getPath()).getAvailableBytes(); }
        catch (RuntimeException unknown) { return 0; }
    }

    /** media-service's KeepJob and its action ids (KeepJob.ACTION_BASE, ACTION_SLOTS). */
    private static final String KEEP_JOB = "net.kckern.daylight.cap.mediaservice.shell.KeepJob";
    private static final String DOWNLOADS = "net.kckern.daylight.cap.mediaservice.shell.DownloadsActivity";
    private static final int KEEP_ACTION_BASE = 7_300, KEEP_ACTION_SLOTS = 100;

    /**
     * Opens Now playing on this phone and starts {@code mediaId} there (p: resumes a track, c:
     * plays a list). Now playing shows the tapped item from its first frame and starts it on
     * its own controller (media-service's Starting extras, set by name: that class is another
     * capability's). Nothing sits over it: Back works at once.
     *
     * @param longItem a book or a talk: Now playing keeps its chapter line's place from the first frame
     */
    private void playHere(String mediaId, String title, String subtitle, String art, boolean longItem) {
        // A quick double tap on a card starts it once, with one Now playing.
        if (!playGuard.admit(mediaId, android.os.SystemClock.elapsedRealtime())) return;
        playGuard.done();   // Now playing takes it from here; only the window holds a repeat
        Intent now = new Intent().setClassName(this, NOW_PLAYING).putExtra("target", "local")
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra("starting.id", mediaId).putExtra("starting.title", title == null ? "" : title)
                .putExtra("starting.subtitle", subtitle == null ? "" : subtitle).putExtra("starting.art", art == null ? "" : art)
                .putExtra("starting.play", true).putExtra("starting.long", longItem);
        try { startActivity(now); }
        catch (RuntimeException absent) { toast("Not available in this build"); }
    }

    /**
     * "Continue listening": long audio this household started and did not finish (books,
     * courses, talks), newest first, from the payload's continue op. A tap resumes it here.
     * Nothing shows when there is nothing, or the payload cannot answer.
     */
    private void loadContinue(LinearLayout into) {
        // Drawn at once from the last answer, so the tab does not jump when the payload
        // answers; redrawn only when the answer is different (a book finished, a new one).
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        String last = cache.getString("continue", "");
        fillContinue(into, last);
        String body;
        try { body = new JSONObject().put("op", "continue").put("limit", 6).toString(); }
        catch (Exception impossible) { return; }
        call("media", body, reply -> {
            org.json.JSONArray items = reply.optJSONArray("items");
            // A refusal is not "nothing to continue": the last answer stays.
            if (items == null) return;
            String now = items.toString();
            // Offline: only what plays from this phone, drawn but never kept as the last answer.
            if (reply.optBoolean("offline", false)) { if (into.getParent() != null) fillContinue(into, now, true); return; }
            int review = Math.max(0, reply.optInt("reviewCount", 0));
            boolean reviewChanged = review != cache.getInt("continueReview", 0);
            if ((now.equals(last) && !reviewChanged) || into.getParent() == null) return;
            cache.edit().putString("continue", now).putInt("continueReview", review).apply();
            fillContinue(into, now);
        }, failure -> { /* nothing to continue is not an error; the last answer stays */ });
    }

    private void fillContinue(LinearLayout into, String json) { fillContinue(into, json, false); }

    private void fillContinue(LinearLayout into, String json, boolean offline) {
        into.removeAllViews();
        shelfView = null;
        org.json.JSONArray items;
        try { items = json == null || json.isEmpty() ? new org.json.JSONArray() : new org.json.JSONArray(json); }
        catch (Exception unreadable) { return; }
        if (items.length() == 0) return;
        List<View> cards = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null) cards.add(continueCard(item));
        }
        // A shelf (shell-kit Shelf): one row of covers that swipes sideways, so Continue never
        // takes the whole tab; "Show all" lays every card out in place when they do not all fit.
        Shelf shelf = new Shelf(this, t, "Continue listening");
        int cardDp = continueCardDp();
        int fit = Shelf.fits(wc.contentDp(getResources().getConfiguration().screenWidthDp), cardDp, wc.gutterDp());
        if (cards.size() > fit || continueExpanded) {
            shelf.action(continueExpanded ? "Show fewer" : "Show all " + cards.size(), "play.continue.more", () -> {
                continueExpanded = !continueExpanded;
                net.kckern.daylight.shellkit.UiTelemetry.event("Home", "continue.show_all", new JSONObject(java.util.Map.of("open", continueExpanded)));
                fillContinue(into, json, offline);
            });
        }
        shelf.items(cards, cardDp).expand(continueExpanded).edgeToEdge(wc.marginDp());
        // Older entries (from before listened time was counted) are not guessed: a one-time
        // row offers to review them; once opened it does not come back (§13).
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        int review = cache.getInt("continueReview", 0);
        if (!offline && review > 0 && !cache.getBoolean("continueReviewOpened", false)) shelf.addView(reviewRow(review), 1);
        into.addView(shelf);
        if (!continueExpanded) shelfView = shelf;
    }

    /** A Continue card's width in the shelf: about two and a half across a phone, more on a tablet. */
    private int continueCardDp() { return wc == WindowClass.COMPACT ? 148 : 176; }

    private boolean continueExpanded;

    /**
     * One book or talk in the Continue shelf (design system): its cover large, how far in as a
     * thin bar under it, the title and the by-line with what is left. A tap resumes it here.
     */
    private View continueCard(JSONObject item) {
        long played = item.optLong("playhead"), duration = item.optLong("duration");
        String title = item.optString("title"), sub = item.optString("subtitle");
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(0, 0, 0, dp(Space.S));
        card.setBackground(t.pressable(t.round(0x00000000, Radius.MEDIUM)));
        AspectCover cover = new AspectCover(this);
        cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        net.kckern.daylight.shellkit.CoverGlyph.behind(cover, t, net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK, dp(continueCardDp()), t.radius(Radius.MEDIUM));
        card.addView(cover, new LinearLayout.LayoutParams(-1, -2));
        loadCover(cover, item.optString("art"));
        // How far in: a thin bar under the cover, as every audiobook player shows it.
        android.widget.FrameLayout bar = new android.widget.FrameLayout(this);
        bar.setBackground(DaylightTheme.round(t.outline, dp(2)));
        View fill = new View(this);
        fill.setBackground(DaylightTheme.round(t.primary, dp(2)));
        fill.setPivotX(0);
        fill.setScaleX(duration > 0 ? Math.min(1f, played / (float) duration) : 0f);
        bar.addView(fill, new android.widget.FrameLayout.LayoutParams(-1, -1));
        LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(-1, dp(4));
        barLp.topMargin = dp(Space.S);
        card.addView(bar, barLp);
        TextView name = t.listTitle(this, title);
        name.setMaxLines(2);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        name.setPadding(0, dp(Space.S), 0, 0);
        card.addView(name);
        String left = ContinueRow.progress(item);
        // Kept on this phone: marked, and the only cards that play with no network.
        boolean here = net.kckern.daylight.shellkit.KeptIndex.onPhone(
                net.kckern.daylight.shellkit.KeptIndex.read(getFilesDir()), item.optString("contentId"));
        boolean reachable = here || online();
        String said = !reachable ? "Needs a connection" : (here ? "On this phone · " : "") + ContinueRow.line(item);
        // "On this phone" is a fact, not an action: muted, with the offline glyph (accent is for primary, selected, progress).
        TextView line = label(said, Type.LABEL, t.inkMuted);
        if (here) {
            android.graphics.drawable.Drawable glyph = getDrawable(net.kckern.daylight.shellkit.R.drawable.daylight_ic_on_phone).mutate();
            int g = dp(14);
            glyph.setBounds(0, 0, g, g);
            glyph.setTint(t.inkMuted);
            line.setCompoundDrawablesRelative(glyph, null, null, null);
            line.setCompoundDrawablePadding(dp(4));
        }
        line.setMaxLines(2);
        line.setEllipsize(android.text.TextUtils.TruncateAt.END);
        card.addView(line);
        card.setContentDescription("Continue " + title + ", " + (reachable ? left : "needs a connection"));
        net.kckern.daylight.shellkit.UiTelemetry.tag(card, "play.continue");
        String id = item.optString("id");
        if (!reachable) card.setAlpha(0.45f);
        card.setOnClickListener(v -> {
            if (!here && !online()) { toast("Needs a connection: this is not kept on the phone"); return; }
            playHere(id, title, sub, item.optString("art"), true);
        });
        // Press and hold: Open · Keep on this phone (or its state) · Mark finished · Remove from Continue listening.
        card.setOnLongClickListener(v -> continueMenu(card, item));
        net.kckern.daylight.shellkit.MoreOptions.attach(card, title, () -> continueMenu(card, item));
        return card;
    }

    /**
     * A Continue card's long-press (ops:docs/superpowers/specs/2026-11-26-phone-lookup-and-browse.md
     * §10): Open (the book's page), Keep on this phone or its state, Mark finished (every
     * part, by the book's id), Remove from Continue listening. Remove and Mark finished take
     * the card away at once, with Undo for 6 s; the hide is home's (every device and the web)
     * and is queued on the phone while home is away.
     */
    private boolean continueMenu(View anchor, JSONObject item) {
        String id = item.optString("id"), cid = item.optString("contentId"), title = item.optString("title");
        JSONObject kept = keptFor(cid);
        long played = item.optLong("playhead"), duration = item.optLong("duration");
        String state = ContinueRow.progress(item);
        if (kept != null) state = net.kckern.daylight.shellkit.KeptIndex.describe(kept) + " · " + state;
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "Home")
                .item(item.optString("art"), net.kckern.daylight.shellkit.CoverFace.glyphKind(
                        net.kckern.daylight.shellkit.CoverFace.isVideo(item.optBoolean("video"), item.optString("kind")),
                        net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK), title, item.optString("subtitle"), state)
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_open, "Open", () -> {
                    if (ContinueRow.grouped(item)) openPage(cid, "book", title, item.optString("art"));
                    else openBookOf(cid, title, item.optString("art"));
                });
        if (kept == null) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_download, "Keep on this phone",
                () -> keepHere(id, title));
        else sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_on_phone, "On this phone", net.kckern.daylight.shellkit.KeptIndex.describe(kept), () -> {
            net.kckern.daylight.shellkit.UiTelemetry.event("Downloads", "keep.screen", new JSONObject());
            openDownloads(null);
        });
        sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_check, "Mark finished", () -> finishFromContinue(item, true))
                .destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_remove_circle, "Remove from Continue listening", () -> hideFromContinue(item, true))
                .show();
        return true;
    }

    /** A book's page by its own id (a Continue row is the book, §13). */
    private void openPage(String contentId, String kind, String title, String art) {
        try {
            startActivity(new Intent().setClassName(this, BROWSE).putExtra("mode", "level").putExtra("parent", "c:" + contentId)
                    .putExtra("kind", kind).putExtra("title", title).putExtra("art", art == null ? "" : art));
        } catch (RuntimeException absent) { toast("Not available in this build"); }
    }

    /** Open: the page of the book a Continue card's part belongs to (its info's album). */
    private void openBookOf(String contentId, String title, String art) {
        call("media", request("parents", "id", contentId).toString(), reply -> {
            JSONObject parents = reply.optJSONObject("parents");
            JSONObject album = parents == null ? null : parents.optJSONObject("album");
            if (album == null || album.optString("id").isEmpty()) { toast("Can't find its book now"); return; }
            try {
                startActivity(new Intent().setClassName(this, BROWSE).putExtra("mode", "level").putExtra("parent", album.optString("id"))
                        .putExtra("kind", album.optString("kind", "book")).putExtra("title", album.optString("title", title))
                        .putExtra("art", art == null ? "" : art));
            } catch (RuntimeException absent) { toast("Not available in this build"); }
        }, failure -> toast("Can't reach home: " + failure));
    }

    /** The cards drawn and cached without (or, Undo, with again) {@code item}. */
    private void withoutCard(JSONObject item, boolean gone) {
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        org.json.JSONArray now = new org.json.JSONArray();
        try {
            org.json.JSONArray all = new org.json.JSONArray(cache.getString("continue", "[]"));
            boolean present = false;
            for (int i = 0; i < all.length(); i++) {
                JSONObject o = all.optJSONObject(i);
                if (o == null) continue;
                if (item.optString("contentId").equals(o.optString("contentId"))) { present = true; if (gone) continue; }
                now.put(o);
            }
            if (!gone && !present) {
                org.json.JSONArray back = new org.json.JSONArray().put(item);
                for (int i = 0; i < now.length(); i++) back.put(now.get(i));
                now = back;
            }
        } catch (Exception unreadable) { return; }
        cache.edit().putString("continue", now.toString()).apply();
        if (continueBox != null) fillContinue(continueBox, now.toString());
    }

    private void snack(String text, Runnable undo) {
        if (pageHost != null) net.kckern.daylight.shellkit.Snack.show(pageHost, t, text, "Undo", undo, 6000);
    }

    /** Remove from Continue listening (or Undo): gone here at once, home told now or when it answers. */
    private void hideFromContinue(JSONObject item, boolean hidden) {
        String cid = item.optString("contentId");
        withoutCard(item, hidden);
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", hidden ? "continue.hide" : "continue.unhide", new JSONObject());
        JSONObject body;
        try { body = new JSONObject().put("op", "continue-hide").put("contentId", cid).put("hidden", hidden); }
        catch (Exception impossible) { return; }
        call("media", body.toString(), reply -> { }, failure -> { /* the payload keeps it and sends it later */ });
        if (hidden) snack("Removed from Continue listening", () -> hideFromContinue(item, false));
    }

    /** Mark finished (or Undo): every part of the book, and the card leaves Continue. */
    private void finishFromContinue(JSONObject item, boolean finished) {
        String cid = item.optString("contentId");
        withoutCard(item, finished);
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", "continue.finished", new JSONObject(java.util.Map.of("undo", !finished)));
        JSONObject body;
        try {
            body = new JSONObject().put("op", "book-finished").put("contentId", cid).put("finished", finished);
            // Undo puts the card's place back (home's "not finished" would start the part over).
            if (!finished) body.put("restoreSeconds", item.optLong("playhead")).put("durationSeconds", item.optLong("duration"))
                    .put("title", item.optString("title")).put("playContentId", item.optString("playContentId", cid));
        }
        catch (Exception impossible) { return; }
        call("media", body.toString(), reply -> {
            // A book kept automatically: its day before removal starts now.
            if (finished) keepJob("finished-check", "");
        }, failure -> {
            toast("Can't mark it finished now: " + failure);
            if (finished) withoutCard(item, false);
        });
        if (finished) snack("Marked finished", () -> finishFromContinue(item, false));
    }

    // ── Continue watching (Phase B2 of the phone video plan) ────────────────────

    /**
     * "Continue watching": the films and episodes this household started and did not finish,
     * newest first, from the payload's continue-watching op (home's carry-on read; Continue
     * listening is another read with other rules and never holds video). Drawn only when it has
     * rows and there is a connection: a video is not kept on the phone, so offline there is
     * nothing to resume and nothing is drawn (never an empty heading, never an error line).
     */
    /** Rows taken out a moment ago, kept out of any refresh until home has surely heard (WatchingRows.Held). */
    private final WatchingRows.Held watchingHeld = new WatchingRows.Held();
    /** Where each taken-out row was, so an Undo or a revert puts it back there. */
    private final java.util.Map<String, Integer> watchingWas = new java.util.HashMap<>();

    private void loadWatching(LinearLayout into) {
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        fillWatching(into, cache.getString("watching", ""));
        String body;
        try { body = new JSONObject().put("op", "continue-watching").put("limit", 6).toString(); }
        catch (Exception impossible) { return; }
        call("media", body, reply -> {
            org.json.JSONArray items = reply.optJSONArray("items");
            // A refusal is not "nothing to continue": what is drawn stays.
            if (items == null || into.getParent() == null) return;
            // Offline: nothing to play, nothing drawn, and the last answer is not kept as if it were fresh.
            if (reply.optBoolean("offline", false)) {
                cache.edit().remove("watching").apply();
                fillWatching(into, "");
                return;
            }
            // A refresh that crossed a mark or a remove still in flight must not bring that row back for a moment.
            String now = watchingHeld.filter(items, android.os.SystemClock.elapsedRealtime()).toString();
            cache.edit().putString("watching", now).apply();
            fillWatching(into, now);
        }, failure -> { /* nothing to continue is not an error: the last answer stays */ });
    }

    private void fillWatching(LinearLayout into, String json) {
        boolean wasEmpty = into.getChildCount() == 0;
        into.removeAllViews();
        org.json.JSONArray items;
        try { items = json == null || json.isEmpty() ? new org.json.JSONArray() : new org.json.JSONArray(json); }
        catch (Exception unreadable) { return; }
        if (!WatchingRows.drawn(online(), items)) return;
        // The section arriving after the tab was drawn fades in rather than snapping the rows below it down.
        if (wasEmpty) { into.setAlpha(0f); into.animate().alpha(1f).setDuration(180).start(); }
        TextView heading = label("Continue watching", Type.TITLE, t.ink);
        heading.setPadding(0, dp(10), 0, dp(4));
        into.addView(heading);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null) into.addView(watchingCard(item));
        }
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", "watching.shown", new JSONObject(java.util.Map.of("count", items.length())));
    }

    private View watchingCard(JSONObject item) {
        final String title = item.optString("title"), line = item.optString("subtitle");
        final boolean still = WatchingRows.still(item);
        // A flat row (design sweep D4): cover (an episode's 16:9 still, a film's poster), title, line, thin bar.
        LinearLayout card = new LinearLayout(this);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setMinimumHeight(dp(still ? 72 : 88));
        card.setPadding(0, dp(8), 0, dp(8));
        card.setBackground(t.pressable(null));
        ImageView cover = new ImageView(this);
        cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        final int w = still ? 96 : 52, h = still ? 54 : 78;
        net.kckern.daylight.shellkit.CoverGlyph.behind(cover, t, net.kckern.daylight.shellkit.CoverFace.glyphKind(true,
                net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK), dp(Math.min(w, h)), t.radius(Radius.SMALL));
        cover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        card.addView(cover, new LinearLayout.LayoutParams(dp(w), dp(h)));
        loadCover(cover, item.optString("art"));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPadding(dp(12), 0, 0, 0);
        TextView name = t.listTitle(this, title);
        name.setMaxLines(2);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(name);
        if (!line.isEmpty()) {
            TextView second = label(line, Type.LABEL, t.inkMuted);
            second.setMaxLines(1);
            second.setEllipsize(android.text.TextUtils.TruncateAt.END);
            words.addView(second);
        }
        if (WatchingRows.hasBar(item)) {
            android.widget.FrameLayout bar = new android.widget.FrameLayout(this);
            bar.setBackground(DaylightTheme.round(t.outline, dp(2)));
            View fill = new View(this);
            fill.setBackground(DaylightTheme.round(t.primary, dp(2)));
            fill.setPivotX(0);
            fill.setScaleX(WatchingRows.fill(item));
            bar.addView(fill, new android.widget.FrameLayout.LayoutParams(-1, -1));
            LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(-1, dp(3));
            barLp.topMargin = dp(6);
            words.addView(bar, barLp);
        }
        card.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        card.setContentDescription("Continue watching " + item.optString("spoken", title));
        net.kckern.daylight.shellkit.UiTelemetry.tag(card, "play.watching");
        card.setOnClickListener(v -> {
            if (!online()) { toast("Needs a connection: video is not kept on the phone"); return; }
            playVideoHere(item, WatchingRows.resumeAtMs(item));
        });
        // Press and hold, and TalkBack's "More options": Play from the start · Play on… · Mark watched · Remove from list.
        card.setOnLongClickListener(v -> watchingMenu(item));
        net.kckern.daylight.shellkit.MoreOptions.attach(card, title, () -> watchingMenu(item));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(6);
        card.setLayoutParams(lp);
        return card;
    }

    /**
     * Opens Now playing on this phone and starts a film or an episode there as video (the
     * explicit flag), resuming where home says it was left, or from {@code atMs} (0 = Play
     * from the start). The Starting frame has the row's title and cover from the first frame.
     */
    private void playVideoHere(JSONObject item, long atMs) {
        String id = item.optString("id");
        if (!playGuard.admit(id, android.os.SystemClock.elapsedRealtime())) return;
        playGuard.done();
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", "watching.play", new JSONObject(java.util.Map.of(
                "kind", item.optString("kind"), "fromStart", atMs == 0, "upNext", item.optBoolean("upNext"))));
        Intent now = new Intent().setClassName(this, NOW_PLAYING).putExtra("target", "local")
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra("starting.id", id).putExtra("starting.title", item.optString("title"))
                .putExtra("starting.subtitle", item.optString("label")).putExtra("starting.art", item.optString("art"))
                .putExtra("starting.play", true).putExtra("starting.long", false).putExtra("starting.video", true);
        if (atMs >= 0) now.putExtra("starting.at", atMs);
        try { startActivity(now); }
        catch (RuntimeException absent) { toast("Not available in this build"); }
    }

    private boolean watchingMenu(JSONObject item) {
        final String cid = item.optString("contentId");
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "Home")
                .item(item.optString("art"), net.kckern.daylight.shellkit.CoverFace.glyphKind(true,
                        net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK), item.optString("title"), item.optString("subtitle"), "");
        if (!item.optBoolean("upNext")) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_replay, "Play from the start", () -> playVideoHere(item, 0));
        else sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_play, "Play", () -> playVideoHere(item, -1));
        sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_cast, "Play on…", () -> {
            try {
                startActivity(new Intent().setClassName(this, BROWSE).putExtra("mode", "level").putExtra("parent", item.optString("id"))
                        .putExtra("kind", item.optString("kind", "movie")).putExtra("title", item.optString("title"))
                        .putExtra("subtitle", item.optString("subtitle")).putExtra("art", item.optString("art")).putExtra("playOn", true));
            } catch (RuntimeException absent) { toast("Not available in this build"); }
        });
        sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_check, "Mark watched", () -> watchedFromWatching(item))
                .destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_remove_circle, "Remove from list", () -> hideFromWatching(item, true))
                .show();
        return true;
    }

    /** The cards drawn and cached without (or, Undo and a revert, with again) {@code item}. */
    private void withoutWatching(JSONObject item, boolean gone) {
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        org.json.JSONArray all;
        try { all = new org.json.JSONArray(cache.getString("watching", "[]")); } catch (Exception unreadable) { return; }
        String cid = item.optString("contentId");
        if (gone) {
            watchingWas.put(cid, Math.max(0, WatchingRows.indexOf(all, cid)));
            watchingHeld.hold(cid, android.os.SystemClock.elapsedRealtime());
        } else {
            watchingHeld.release(cid);
        }
        org.json.JSONArray now = gone ? WatchingRows.without(all, cid)
                : WatchingRows.with(all, item, watchingWas.containsKey(cid) ? watchingWas.get(cid) : 0);
        cache.edit().putString("watching", now.toString()).apply();
        if (watchingBox != null) fillWatching(watchingBox, now.toString());
    }

    /** Remove from list (or Undo): gone here at once; home's removed list is told now, or when it answers (the payload keeps it). */
    private void hideFromWatching(JSONObject item, boolean hidden) {
        withoutWatching(item, hidden);
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", hidden ? "watching.hide" : "watching.unhide", new JSONObject());
        JSONObject body;
        try { body = new JSONObject().put("op", "continue-hide").put("contentId", item.optString("contentId")).put("hidden", hidden); }
        catch (Exception impossible) { return; }
        call("media", body.toString(), reply -> { }, failure -> {
            // The payload did not take it: the row comes back rather than being gone on this screen alone.
            if (hidden) { withoutWatching(item, false); toast("Can't remove it now: " + failure); }
            else { withoutWatching(item, true); toast("Can't bring it back now: " + failure); }
        });
        if (hidden) snack("Removed from Continue watching", () -> hideFromWatching(item, false));
    }

    /** Mark watched: the row leaves at once and comes back with a note if home did not take the mark. */
    private void watchedFromWatching(JSONObject item) {
        withoutWatching(item, true);
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", "watching.watched", new JSONObject());
        JSONObject body;
        try { body = new JSONObject().put("op", "mark-finished").put("ids", new org.json.JSONArray().put(item.optString("contentId"))).put("finished", true); }
        catch (Exception impossible) { return; }
        call("media", body.toString(), reply -> {
            if (reply.optInt("marked", 0) > 0) toast("Marked watched");
            else { withoutWatching(item, false); toast("Could not mark it watched"); }
        }, failure -> { withoutWatching(item, false); toast("Can't mark it watched now: " + failure); });
    }

    /** "Review 3 older items": the one-time row at the top of Continue (§13). */
    private View reviewRow(int count) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(56));
        // The Continue box is edge to edge: the row insets itself by the page margin.
        row.setPaddingRelative(dp(wc.marginDp()), dp(4), dp(wc.marginDp()), dp(4));
        row.setBackground(t.pressable(null));
        ImageView icon = new ImageView(this);
        icon.setImageResource(net.kckern.daylight.shellkit.R.drawable.daylight_ic_tune);
        icon.setImageTintList(android.content.res.ColorStateList.valueOf(t.inkMuted));
        row.addView(icon, new LinearLayout.LayoutParams(dp(24), dp(24)));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPadding(dp(16), 0, 0, 0);
        words.addView(t.text(this, ContinueRow.reviewLabel(count), Type.BODY, t.ink, true));
        words.addView(label("From before listening time was counted: keep or clear them", Type.LABEL, t.inkMuted));
        row.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(PlaylistPicker.glyph(this, "›", 20, t.inkMuted));
        row.setContentDescription(ContinueRow.reviewLabel(count) + ". Keep or clear each");
        net.kckern.daylight.shellkit.UiTelemetry.tag(row, "continue.review");
        row.setOnClickListener(v -> openReview());
        return row;
    }

    /**
     * The review sheet: each older entry with Keep and Clear, and Clear all. Opening it is the
     * one time the row is offered; undecided entries stay in Continue as they are.
     */
    private void openReview() {
        getSharedPreferences("daylight.home", MODE_PRIVATE).edit().putBoolean("continueReviewOpened", true).apply();
        net.kckern.daylight.shellkit.UiTelemetry.event("Home", "continue.review_open", new JSONObject());
        net.kckern.daylight.shellkit.BottomSheet sheet = new net.kckern.daylight.shellkit.BottomSheet(this);
        LinearLayout body = sheet.body();
        TextView heading = t.text(this, "Older items in Continue listening", Type.TITLE, t.ink, true);
        body.addView(heading);
        TextView why = label("These were listed before listening time was counted. Keep the ones you are listening to.", Type.LABEL, t.inkMuted);
        why.setPadding(0, dp(4), 0, dp(8));
        body.addView(why);
        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        body.addView(list);
        list.addView(label("Loading…", Type.LABEL, t.inkMuted));
        sheet.onDismiss(() -> { if (continueBox != null) loadContinue(continueBox); });
        sheet.show();
        call("media", request("continue-review").toString(), reply -> {
            list.removeAllViews();
            org.json.JSONArray items = reply.optJSONArray("items");
            if (items == null || items.length() == 0) { list.addView(label("Nothing to review.", Type.LABEL, t.inkMuted)); return; }
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null) list.addView(reviewItem(item, list));
            }
            TextView all = t.text(this, "Clear all", Type.LABEL, t.danger, true);
            all.setGravity(Gravity.CENTER_VERTICAL);
            all.setMinHeight(dp(48));
            all.setBackground(t.pressable(null));
            all.setOnClickListener(v -> decide(null, "clear", () -> { list.removeAllViews(); list.addView(label("Cleared.", Type.LABEL, t.inkMuted)); }));
            net.kckern.daylight.shellkit.UiTelemetry.tag(all, "continue.review_clear_all");
            body.addView(all);
        }, failure -> { list.removeAllViews(); list.addView(label("Can't reach home: " + failure, Type.LABEL, t.inkMuted)); });
    }

    private View reviewItem(JSONObject item, LinearLayout list) {
        String cid = item.optString("contentId"), title = item.optString("title");
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(64));
        ImageView cover = new ImageView(this);
        cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        net.kckern.daylight.shellkit.CoverGlyph.behind(cover, t, net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK, dp(44), t.radius(Radius.SMALL));
        row.addView(cover, new LinearLayout.LayoutParams(dp(44), dp(44)));
        loadCover(cover, item.optString("art"));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPadding(dp(12), 0, dp(4), 0);
        TextView name = t.listTitle(this, title);
        name.setMaxLines(1);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(name);
        TextView line = label(ContinueRow.line(item), Type.LABEL, t.inkMuted);
        line.setMaxLines(1);
        line.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(line);
        row.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        TextView keep = t.text(this, "Keep", Type.LABEL, t.ink, true);
        TextView clear = t.text(this, "Clear", Type.LABEL, t.ink, true);
        for (TextView b : new TextView[] { keep, clear }) {
            b.setGravity(Gravity.CENTER);
            b.setMinHeight(dp(48));
            b.setMinWidth(dp(56));
            b.setBackground(t.pressable(null));
            row.addView(b);
        }
        keep.setContentDescription("Keep " + title + " in Continue listening");
        clear.setContentDescription("Clear " + title + " from Continue listening");
        keep.setOnClickListener(v -> decide(cid, "keep", () -> list.removeView(row)));
        clear.setOnClickListener(v -> decide(cid, "clear", () -> { list.removeView(row); withoutCard(item, true); }));
        return row;
    }

    /** One decision (or Clear all, contentId null) sent home; {@code done} runs when home took it. */
    private void decide(String contentId, String decision, Runnable done) {
        JSONObject body;
        try {
            body = new JSONObject().put("op", "continue-decide").put("decision", decision);
            if (contentId == null) body.put("all", true); else body.put("contentId", contentId);
            net.kckern.daylight.shellkit.UiTelemetry.event("Home", "continue.review_decide",
                    new JSONObject().put("decision", decision).put("all", contentId == null));
        } catch (Exception impossible) { return; }
        call("media", body.toString(), reply -> done.run(), failure -> toast("Can't reach home: " + failure));
    }

    /** "2 h 31 min left", "18 min left", "Under a minute left". */
    static String timeLeft(long seconds) {
        // One rule for "left" on every phone surface: the whole book from its place, at 1×.
        return net.kckern.daylight.shellkit.TimeLeft.words(seconds);
    }

    /** The playlists already chosen, as cover tiles (three across a phone, more on a tablet); a tap plays one here. */
    private void playlistTiles(java.util.List<DrivingRadioSettings.Staple> playlists) {
        AdaptiveGrid covers = gridFor(GRID_COVERS);
        for (DrivingRadioSettings.Staple p : playlists) {
            LinearLayout tile = new LinearLayout(this);
            tile.setOrientation(LinearLayout.VERTICAL);
            // Just the cover and the name under it (design sweep D4): no box around the box.
            tile.setPadding(0, 0, 0, dp(Space.S));
            tile.setBackground(t.pressable(t.round(0x00000000, Radius.SMALL)));
            AspectCover cover = new AspectCover(this);
            cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
            net.kckern.daylight.shellkit.CoverGlyph.behind(cover, t, net.kckern.daylight.shellkit.CoverGlyph.Kind.PLAYLIST, dp(108), t.radius(Radius.SMALL));
            tile.addView(cover, new LinearLayout.LayoutParams(-1, -2));
            loadCover(cover, p.art);
            TextView name = t.text(this, p.title, Type.LABEL, t.ink, true);
            name.setMaxLines(2);
            name.setEllipsize(android.text.TextUtils.TruncateAt.END);
            name.setPadding(0, dp(6), 0, 0);
            tile.addView(name);
            tile.setContentDescription("Play " + p.title);
            net.kckern.daylight.shellkit.UiTelemetry.tag(tile, "play.playlist");
            String id = p.id;
            tile.setOnClickListener(v -> playHere("c:" + id, p.title, "", p.art, false));
            tile.setOnLongClickListener(v -> keepMenu(tile, "c:" + id, id, "playlist", p.title, p.art));
            net.kckern.daylight.shellkit.MoreOptions.attach(tile, p.title, () -> keepMenu(tile, "c:" + id, id, "playlist", p.title, p.art));
            covers.addItem(tile);
        }
        grid = null;
    }

    /** A cover seen before (here or on another screen) draws in this frame; others load off the main thread. */
    private void loadCover(ImageView into, String url) {
        if (url == null) url = "";
        if (url.equals(into.getTag())) return;
        into.setTag(url);
        into.setImageDrawable(null);
        if (url.isEmpty()) return;
        android.graphics.Bitmap hit = net.kckern.daylight.shellkit.PlaylistArtwork.cached(url, 360);
        if (hit != null) { into.setImageBitmap(hit); return; }
        final String wanted = url;
        artworkWorker.execute(() -> {
            android.graphics.Bitmap b = net.kckern.daylight.shellkit.PlaylistArtwork.load(wanted, 360);
            if (b != null) runOnUiThread(() -> { if (!isDestroyed() && wanted.equals(into.getTag())) into.setImageBitmap(b); });
        });
    }

    /** A square cover as wide as its tile. */
    private static final class AspectCover extends ImageView {
        AspectCover(android.content.Context c) { super(c); }
        @Override protected void onMeasure(int w, int h) { super.onMeasure(w, w); }
    }

    private void addConnections() {
        // The phone as a TV remote: one row per screen, straight to its D-pad (up, down,
        // left, right, OK, Back) for the FHE menu, Charades or any menu, when no remote is
        // in reach. The list is drawn from the last answer at once, then refreshed.
        Intent remote = new Intent().setClassName(this, NOW_PLAYING);
        if (getPackageManager().resolveActivity(remote, 0) != null) {
            section("Remote control");
            LinearLayout screensBox = new LinearLayout(this);
            screensBox.setOrientation(LinearLayout.VERTICAL);
            screensBox.setClipChildren(false);   // its list reaches into the page margin
            column.addView(screensBox);
            loadRemotes(screensBox, remote);
            section("Devices");
        }
        flatRow("Freematics", "Manage Bluetooth connection", "open", "›",
                () -> startActivity(new Intent(this, FreematicsActivity.class)));
    }

    private void loadRemotes(LinearLayout into, Intent remote) {
        android.content.SharedPreferences cache = getSharedPreferences("daylight.home", MODE_PRIVATE);
        String last = cache.getString("screens", "");
        // Never a bare heading (audit): with nothing kept yet it says it is looking.
        if (last.isEmpty()) {
            into.removeAllViews();
            into.addView(label("Looking for screens…", Type.LABEL, t.inkMuted));
        } else {
            fillRemotes(into, remote, last);
        }
        call("media", "{\"op\":\"screens\"}", reply -> {
            org.json.JSONArray items = reply.optJSONArray("items");
            String now = items == null ? "[]" : items.toString();
            if (into.getParent() == null) return;
            if (now.equals(last) && !last.isEmpty()) return;
            cache.edit().putString("screens", now).apply();
            fillRemotes(into, remote, now);
        }, failure -> {
            if (into.getParent() == null) return;
            if (last.isEmpty()) {
                into.removeAllViews();
                into.addView(label("Screens are listed when home can be reached.", Type.LABEL, t.inkMuted));
            } else {
                // The last list stays, and says it is the last one.
                into.addView(label("Couldn't reach home · showing the last list", Type.LABEL, t.inkMuted), 0);
            }
        });
    }

    private void fillRemotes(LinearLayout into, Intent remote, String json) {
        into.removeAllViews();
        org.json.JSONArray items;
        try { items = json == null || json.isEmpty() ? new org.json.JSONArray() : new org.json.JSONArray(json); }
        catch (Exception unreadable) { return; }
        LinearLayout saved = column;
        AdaptiveGrid savedGrid = grid;
        int savedKind = gridKind;
        column = into;
        grid = null;
        int shown = 0;
        try {
            for (int i = 0; i < items.length(); i++) {
                JSONObject sc = items.optJSONObject(i);
                if (sc == null) continue;
                String id = sc.optString("id"), name = sc.optString("name", id);
                // A speaker or headset has no screen to move around: no remote for it.
                if (id.isEmpty() || "speaker".equals(sc.optString("type"))) continue;
                shown++;
                flatRow(name, "Arrows, OK and Back", "remote", "›", () -> startActivity(new Intent(remote)
                        .putExtra("target", id).putExtra("targetName", name).putExtra("pad", true)
                        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)));
            }
        } finally {
            column = saved;
            grid = savedGrid;
            gridKind = savedKind;
        }
        if (shown == 0) into.addView(label("No screens to control", Type.LABEL, t.inkMuted));
    }

    private void returnCaptureShortcut(JSONObject action) {
        try {
            returnShortcut(action, LauncherCaptureShortcut.issue(this, action.optString("id")));
        } catch (RuntimeException unavailable) {
            toast("Could not save the capture shortcut. Try again.");
        }
    }

    private void returnLauncherShortcut(JSONObject page) {
        returnShortcut(page, "daylight://bookmark/" + page.optString("id"));
    }

    /** A launcher icon in the app's green with the glyph inset: white-on-transparent vanishes on most launchers. */
    private android.graphics.Bitmap greenIcon(int glyphResource, boolean adaptive) {
        int size = 192;
        android.graphics.Bitmap bitmap = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Canvas canvas = new android.graphics.Canvas(bitmap);
        android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        // A launcher icon is not themed by dark mode: always the light theme's primary.
        android.content.res.Configuration light = new android.content.res.Configuration(getResources().getConfiguration());
        light.uiMode = (light.uiMode & ~android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                | android.content.res.Configuration.UI_MODE_NIGHT_NO;
        int brand = DaylightTheme.of(createConfigurationContext(light)).primary;
        paint.setColor(brand);
        if (adaptive) canvas.drawColor(brand);
        else canvas.drawRoundRect(new android.graphics.RectF(0, 0, size, size), size * 0.22f, size * 0.22f, paint);
        android.graphics.drawable.Drawable glyph = getDrawable(glyphResource);
        if (glyph != null) {
            int inset = size / 4;
            glyph.setBounds(inset, inset, size - inset, size - inset);
            glyph.draw(canvas);
        }
        return bitmap;
    }

    private void returnShortcut(JSONObject page, String link) {
        Intent open = SurfaceCache.viewIntent(this, link)
                .setClassName(this, "net.kckern.daylight.cap.notifications.shell.LinkActivity");
        Intent result = new Intent().putExtra(Intent.EXTRA_SHORTCUT_NAME, page.optString("label"))
                .putExtra(Intent.EXTRA_SHORTCUT_INTENT, open)
                .putExtra(Intent.EXTRA_SHORTCUT_ICON, greenIcon(drawable(page.optString("icon")), false));
        setResult(RESULT_OK, result);
        finish();
    }

    private void pinPage(JSONObject page) {
        String id = page.optString("id");
        String title = page.optString("label");
        if (!id.startsWith("saved-")) {
            confirmShortcut(id, title);
            return;
        }
        confirmShortcut(title, () -> {
            LauncherPlacement placement = beginPlacement(id, title, false);
            if (placement == null) return;
            placementEvent("placement.request", new String[] {"id", id, "kind", "bookmark",
                    "request", placement.requestId, "launcher", launcherPackage()});
            ShortcutManager manager = getSystemService(ShortcutManager.class);
            try {
                ShortcutInfo shortcut = new ShortcutInfo.Builder(this, "bookmark-" + id)
                        .setShortLabel(title).setIcon(Icon.createWithAdaptiveBitmap(greenIcon(drawable("star"), true)))
                        .setIntent(SurfaceCache.viewIntent(this, "daylight://bookmark/" + id)).build();
                if (manager != null && manager.isRequestPinShortcutSupported()
                        && manager.requestPinShortcut(shortcut, callback(placement).getIntentSender())) return;
            } catch (RuntimeException unavailable) {
                // Report a refused handoff below.
            }
            refused(placement);
        });
    }

    private void confirmShortcut(String id, String title) {
        confirmShortcut(title, () -> {
            LauncherPlacement placement = beginPlacement(id, title, false);
            if (placement == null) return;
            String request = request("pin", "id", id, "requestId", placement.requestId).toString();
            placementEvent("placement.request", new String[] {"id", id, "kind", "action",
                    "request", placement.requestId, "launcher", launcherPackage()});
            call("phone-pin-action", request, result -> {}, message -> {
                placementEvent("placement.refused", new String[] {"id", id, "request", placement.requestId,
                        "why", message == null ? "" : message});
                refused(placement);
            });
        });
    }

    /** Asks Android to place it at once: Android's own prompt is the confirmation, and a second dialog first is friction. */
    private void confirmShortcut(String title, Runnable pin) {
        if (placementActive()) {
            placementEvent("placement.busy", new String[] {"title", title});
            return;
        }
        pin.run();
    }

    private void pickPlaylistToAdd() {
        PlaylistPicker.show(this, "Add to Drive", entry -> showPlaylistSheet(entry.id, entry.title, entry.art,
                this::drawStagedPlaylists));
    }

    private void showDrivingRadio() {
        DrivingRadioScreen.show(this);
    }

    /** The Drive list: the playlists on the car's Drive tab, and a button to add more. */
    /** The home's own root while Drive playlists covers it: Back puts it back as it was. */
    private View homeRoot;

    private void showMediaChoices() {
        if (playlistScreen != null) return;
        android.view.ViewGroup frame = findViewById(android.R.id.content);
        homeRoot = frame != null && frame.getChildCount() > 0 ? frame.getChildAt(0) : null;
        playlistRow = null;
        playlistScreen = new LinearLayout(this);
        playlistScreen.setOrientation(LinearLayout.VERTICAL);
        playlistScreen.setBackgroundColor(t.background);
        playlistScreen.setPadding(dp(16), dp(8), dp(16), 0);

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        Button back = actionButton("‹", "back to setup", this::closeMediaChoices);
        back.setContentDescription("Back to setup");
        header.addView(back, dp(48), dp(48));
        TextView heading = label("Drive playlists", Type.HEADLINE, t.ink);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true); // API 28; the phone floor is 26
        header.addView(heading, new LinearLayout.LayoutParams(0, -2, 1));
        TextView add = PlaylistPicker.text(this, "+ Add", Type.BODY, t.onPrimary, true);
        add.setGravity(Gravity.CENTER);
        add.setBackground(t.round(t.primary, Radius.LARGE));
        add.setOnClickListener(v -> pickPlaylistToAdd());
        header.addView(add, new LinearLayout.LayoutParams(dp(88), dp(40)));
        playlistScreen.addView(header);

        ScrollView scroll = new ScrollView(this);
        playlistScreen.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(content);
        playlistGrid = new LinearLayout(this);
        playlistGrid.setOrientation(LinearLayout.VERTICAL);
        content.addView(playlistGrid);
        playlistStatus = label("", Type.BODY, t.ink);
        playlistStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(playlistStatus);
        setContentView(playlistScreen);
        slideIn(playlistScreen, 1);
        drawStagedPlaylists();
    }

    private void drawStagedPlaylists() {
        if (playlistGrid == null) return;
        playlistGrid.removeAllViews();
        playlistRow = null;
        DrivingRadioSettings radio = new DrivingRadioSettings(this);
        String[] weekdays = new java.text.DateFormatSymbols().getWeekdays();
        int shown = 0;
        for (DrivingRadioSettings.Staple playlist : radio.staged()) {
            if (!radio.isStaple(playlist.id)) continue;
            shown++;
            String where = net.kckern.daylight.shellkit.PlaylistUse.describe(radio.snapshot(), playlist.id, weekdays);
            addPlaylist(playlist.id, playlist.title, where);
            // A tile with no cover on disk fetches it (audit: it kept its placeholder for good).
            if (PlaylistWidgetArtwork.read(this, "c:" + playlist.id) == null) PlaylistPicker.cacheCover(this, playlist.id, playlist.art,
                    () -> { if (!isDestroyed() && playlistGrid != null) drawStagedPlaylists(); });
        }
        playlistStatus.setVisibility(shown == 0 ? View.VISIBLE : View.GONE);
        playlistStatus.setText("Nothing on Drive yet. Tap + Add to choose playlists for the car's Drive tab.");
    }

    private void managePlaylist(String contentId, String title) {
        showPlaylistSheet(contentId, title, "", this::drawStagedPlaylists);
    }

    /**
     * One sheet for a playlist. The Drive list is the one curated list: the playlist is on it
     * or not, and the button says so. Shuffle is a setting of the playlist wherever it plays.
     * A playlist only a widget or a day of Driving Radio uses is remembered quietly (its title
     * and cover, for the car) but is not on Drive until it is added here.
     */
    private void showPlaylistSheet(String contentId, String title, String art, Runnable changed) {
        DrivingRadioSettings radio = new DrivingRadioSettings(this);
        boolean remembered = placements.isStaged(contentId);
        boolean onDrive = remembered && radio.isStaple(contentId);
        String cover = art == null || art.isEmpty() ? radio.art(contentId) : art;
        boolean[] shuffle = {placements.shuffle(contentId)};
        String uses = remembered ? net.kckern.daylight.shellkit.PlaylistUse.describe(
                radio.snapshot(), contentId, new java.text.DateFormatSymbols().getWeekdays()) : "";
        Sheet sheet = new Sheet(this).header(contentId, cover, title, uses.isEmpty() ? "Not on Drive" : uses);
        sheet.toggle("Shuffle", "Play in random order", shuffle[0], on -> {
            shuffle[0] = on;
            if (remembered) {
                placements.stage(contentId, title, on);
                PlaylistWidgetState.redraw(this);
            }
        });
        if (!onDrive) {
            sheet.button("Add to Drive", Sheet.Style.PRIMARY, () -> {
                radio.remember(contentId, title, cover);
                placements.stage(contentId, title, shuffle[0]);
                radio.setStaple(contentId, true);
                PlaylistPicker.cacheCover(this, contentId, cover);
                PlaylistWidgetState.redraw(this);
                changed.run();
            });
        }
        if (canPinWidgets()) sheet.button("Add widget to Home", onDrive ? Sheet.Style.PRIMARY : Sheet.Style.TONAL,
                () -> pinWidget(contentId, title));
        else sheet.button("How to add it to Home", Sheet.Style.TONAL, () -> showManualWidgetPlacement(title));
        if (onDrive) {
            sheet.button("Remove from Drive", Sheet.Style.DANGER, () -> {
                radio.setStaple(contentId, false);
                radio.forgetIfUnused(contentId);
                PlaylistWidgetState.redraw(this);
                changed.run();
            });
        }
        sheet.onDismiss(changed);
        sheet.show();
    }

    private void slideIn(View screen, int direction) {
        screen.setTranslationX(direction * getResources().getDisplayMetrics().widthPixels);
        screen.animate().translationX(0).setDuration(Motion.MOVE_MS)
                .setInterpolator(Motion.enter()).start();
    }

    @Override public void onBackPressed() {
        if (playlistScreen == null) super.onBackPressed();
        else closeMediaChoices();
    }

    private void closeMediaChoices() {
        playlistScreen = null;
        playlistGrid = null;
        playlistRow = null;
        playlistStatus = null;
        // The home as it was (audit: Back rebuilt the whole home); only its page is redrawn,
        // since the Drive list may have changed what the Play tab shows.
        View root = homeRoot;
        homeRoot = null;
        if (root != null && root.getParent() == null) {
            setContentView(root);
            rebuildPage();
        } else {
            draw();
        }
        slideIn(column, -1);
    }

    private void addPlaylist(String contentId, String title, String where) {
        if (contentId.isEmpty() || title.isEmpty()) return;
        if (playlistRow == null || playlistRow.getChildCount() == 3) {
            playlistRow = new LinearLayout(this);
            playlistRow.setWeightSum(3);
            playlistGrid.addView(playlistRow, new LinearLayout.LayoutParams(-1, -2));
        }
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setPadding(dp(4), dp(4), dp(4), dp(12));
        tile.setFocusable(true);
        tile.setContentDescription("Manage " + title + ". " + where);
        ImageView cover = new ImageView(this) {
            @Override protected void onMeasure(int width, int height) {
                int side = View.MeasureSpec.getSize(width);
                setMeasuredDimension(side, side);
            }
        };
        cover.setBackgroundColor(t.tile);
        cover.setImageResource(drawable("play"));
        cover.setScaleType(ImageView.ScaleType.CENTER);
        cover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        tile.addView(cover, new LinearLayout.LayoutParams(-1, -2));
        TextView name = label(title, Type.LABEL, t.ink);
        tile.setOnClickListener(view -> managePlaylist(contentId, title));
        name.setPadding(0, dp(6), 0, 0);
        name.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        tile.addView(name);
        TextView note = label(where, Type.CAPTION, t.inkMuted);
        note.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        tile.addView(note);
        playlistRow.addView(tile, new LinearLayout.LayoutParams(0, -2, 1));

        Bitmap cached = PlaylistWidgetArtwork.read(this, "c:" + contentId);
        if (cached != null) {
            cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
            cover.setImageBitmap(cached);
        }
    }

    /**
     * Whether this phone's launcher will take a pin request for a widget. Apex does not: it
     * ignores the request, so there the owner places the widget from Android Home and picks the
     * playlist in the widget's own chooser.
     */
    private boolean canPinWidgets() {
        Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
        android.content.pm.ResolveInfo launcher = getPackageManager().resolveActivity(home,
                android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
        String launcherPackage = launcher == null || launcher.activityInfo == null
                ? "" : launcher.activityInfo.packageName;
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        return !"com.anddoes.launcher".equals(launcherPackage) && manager != null
                && manager.isRequestPinAppWidgetSupported();
    }

    private void pinWidget(String contentId, String title) {
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        if (!canPinWidgets()) {
            showManualWidgetPlacement(title);
            return;
        }

        LauncherPlacement placement = beginPlacement(contentId, title, true);
        if (placement == null) {
            if (placementActive()) showManualWidgetPlacement(title);
            return;
        }
        try {
            if (manager.requestPinAppWidget(new ComponentName(this, ButtonWidgetProvider.class), null,
                    callback(placement))) {
                showWidgetHandoff(placement);
                return;
            }
        } catch (RuntimeException unavailable) {
            // A launcher can become unavailable between checking and requesting.
        }
        refused(placement);
        showManualWidgetPlacement(title);
    }

    private void showWidgetHandoff(LauncherPlacement request) {
        AlertDialog progress = new AlertDialog.Builder(this, DaylightTheme.alert()).setTitle(request.title)
                .setMessage("Confirm placement in Android.")
                .setNegativeButton("Close", null)
                .setNeutralButton("Place manually", (dialog, which) -> showManualWidgetPlacement(request.title))
                .show();
        Runnable check = new Runnable() {
            @Override public void run() {
                if (!progress.isShowing() || isFinishing() || isDestroyed()) return;
                LauncherPlacement current = placements.get(request.requestId);
                LauncherPlacement.Status status = current == null ? LauncherPlacement.Status.REFUSED
                        : current.status(System.currentTimeMillis());
                switch (status) {
                    case ADDED:
                    case EXTRA_WIDGET:
                        progress.setMessage("Widget added to Android Home.");
                        progress.getButton(AlertDialog.BUTTON_NEUTRAL).setVisibility(View.GONE);
                        break;
                    case CONFIRM:
                        timer.postDelayed(this, 300);
                        break;
                    default:
                        progress.setMessage("Android did not confirm placement. Check Home before trying again, or choose Place manually.");
                }
            }
        };
        progress.setOnDismissListener(dialog -> timer.removeCallbacks(check));
        timer.post(check);
    }

    /** The real steps, for a launcher that cannot be asked to add the widget. */
    private void showManualWidgetPlacement(String title) {
        Sheet sheet = new Sheet(this).heading("Put a playlist on Home",
                "Your launcher adds widgets itself, so it takes three steps there.");
        sheet.step(1, "Touch and hold an empty spot on your home screen.")
                .step(2, "Open Widgets, find " + getApplicationInfo().loadLabel(getPackageManager()) + " and drag Playlist onto the page.")
                .step(3, title == null || title.isEmpty()
                        ? "Choose a playlist. You can search the whole list."
                        : "Choose " + title + ". You can search the whole list.")
                .button("Go to Home", Sheet.Style.PRIMARY, () -> startActivity(
                        new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)))
                .button("Not now", Sheet.Style.TONAL, () -> { })
                .show();
    }

    private PendingIntent callback(LauncherPlacement placement) {
        Intent callback = new Intent(this, ButtonWidgetProvider.class)
                .setAction(placement.playlist ? ButtonWidgetProvider.PIN_ACTION : ButtonWidgetProvider.SHORTCUT_PIN_ACTION)
                .setData(Uri.parse("daylight-widget://" + (placement.playlist ? "pin/" : "shortcut/") + placement.requestId));
        int flags = PendingIntent.FLAG_ONE_SHOT;
        if (!placement.playlist) flags |= PendingIntent.FLAG_IMMUTABLE;
        else if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(this, 0, callback, flags);
    }

    private LauncherPlacement beginPlacement(String contentId, String title, boolean playlist) {
        if (placementActive()) return null;
        if (contentId.isEmpty() || title.isEmpty()) {
            toast("This item could not be prepared for placement.");
            return null;
        }
        LauncherPlacement placement = placements.begin(contentId, title, playlist);
        if (placement == null) toast("Could not prepare placement. Try again.");
        return placement;
    }

    private void refused(LauncherPlacement placement) {
        LauncherPlacement current = placements.get(placement.requestId);
        if (current != null && current.status(System.currentTimeMillis()) != LauncherPlacement.Status.ADDED) {
            placements.write(current.refuse(), 0);
        }
    }

    private boolean placementActive() {
        long now = System.currentTimeMillis();
        return placements.requests().stream().anyMatch(request -> request.status(now) == LauncherPlacement.Status.CONFIRM);
    }

    /** A placement finished or was cleared: the item moves between "On your home screen" and "Available". */
    private void onPlacementChanged() {
        String now = placements.addedSignature();
        // A new confirmation, even of an item placed before and since taken off Home (its id
        // is already in the signature, so the signature alone would not change).
        java.util.Set<String> confirmed = placements.addedRequestIds();
        boolean newlyConfirmed = !confirmedSeen.containsAll(confirmed);
        confirmedSeen = confirmed;
        boolean newlyAdded = !now.equals(addedSeen) || newlyConfirmed;
        if (newlyAdded && tabsShown() && pageHost != null) {
            addedSeen = now;
            rebuildPage();
            // A game just placed: the launcher now holds it, so its row shows ✓.
            if (tab == HomeSections.GAMES) loadGames();
        }
        // Like any app that pins a shortcut: step aside so the new icon is seen landing on Home.
        if (newlyConfirmed && observingPlacement) {
            toast("Added to your home screen");
            // Home itself, not whatever task is behind this one (a game left open in RetroArch).
            timer.postDelayed(() -> {
                if (isFinishing() || isDestroyed()) return;
                try {
                    startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (RuntimeException noHome) {
                    moveTaskToBack(true);
                }
            }, 700);
        }
        drawPlacement();
    }

    /** Redraw the current tab in place, with no slide. */
    private void rebuildPage() {
        if (pageHost == null) return;
        for (int i = pageHost.getChildCount() - 1; i >= 0; i--) pageHost.getChildAt(i).animate().cancel();
        pageHost.removeAllViews();
        page = buildPage();
        pageHost.addView(page);
    }

    private void drawPlacement() {
        if (!observingPlacement || placementPanel == null) return;
        timer.removeCallbacks(placementTimeout);
        placementPanel.removeAllViews();
        long now = System.currentTimeMillis();
        boolean active = false;
        List<LauncherPlacement> requests = placements.requests();
        requests.removeIf(request -> request.playlist);
        for (LauncherPlacement request : LauncherPlacement.visible(requests, now)) {
            LauncherPlacement.Status status = request.status(now);
            // A finished placement is shown by where the item sits (On your home screen), not a banner.
            if (status == LauncherPlacement.Status.ADDED) continue;
            if (status == LauncherPlacement.Status.UNCONFIRMED && unconfirmedLogged.add(request.requestId)) {
                placementEvent("placement.unconfirmed", new String[] {"id", request.contentId,
                        "request", request.requestId, "launcher", launcherPackage()});
            }
            if (status == LauncherPlacement.Status.CONFIRM) {
                active = true;
                timer.postDelayed(placementTimeout, Math.max(1, request.startedAt + LauncherPlacement.TIMEOUT_MS - now));
            }
            addPlacementStatus(request, status);
        }
        updateSetupAvailability(active);
    }

    private void addPlacementStatus(LauncherPlacement request, LauncherPlacement.Status status) {
        String message;
        switch (status) {
            case CONFIRM: message = "Confirm in Android"; break;
            // (UNCONFIRMED is logged once per request in drawPlacement.)
            case UNCONFIRMED: message = "Placement unconfirmed. Check Android Home before trying again."; break;
            case REFUSED: message = "Android was not asked to place it. Tap the item to try again."; break;
            case EXTRA_WIDGET:
                message = "Two widgets were added for this placement. If both are still on Android Home, touch and hold the extra widget, then choose Remove.";
                break;
            default: message = "Added to your home screen";
        }
        boolean problem = status == LauncherPlacement.Status.UNCONFIRMED || status == LauncherPlacement.Status.REFUSED
                || status == LauncherPlacement.Status.EXTRA_WIDGET;
        // A banner, not a loose line: a check on good news, an amber card for anything to act on.
        LinearLayout banner = new LinearLayout(this);
        banner.setOrientation(LinearLayout.VERTICAL);
        banner.setPadding(dp(16), dp(12), dp(8), dp(12));
        banner.setBackground(t.round(problem ? t.attentionContainer : t.surfaceVariant, Radius.MEDIUM));
        // Every banner can be put away: ✕ forgets this attempt (the item is not changed).
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView headline = PlaylistPicker.text(this, (problem ? "" : "✓  ") + request.title, Type.BODY, t.ink, true);
        top.addView(headline, new LinearLayout.LayoutParams(0, -2, 1));
        TextView close = PlaylistPicker.glyph(this, "✕", 18, t.inkMuted);
        close.setPadding(dp(12), dp(4), dp(12), dp(4));
        close.setContentDescription("Dismiss");
        close.setBackground(t.pressable(null));
        net.kckern.daylight.shellkit.UiTelemetry.tag(close, "placement.dismiss");
        close.setOnClickListener(v -> { placements.dismiss(request.requestId); drawPlacement(); });
        top.addView(close);
        banner.addView(top);
        TextView detail = PlaylistPicker.text(this, message, Type.LABEL, t.ink, false);
        banner.addView(detail);
        if (status == LauncherPlacement.Status.UNCONFIRMED || status == LauncherPlacement.Status.REFUSED) {
            TextView retry = PlaylistPicker.text(this, "Tap the item below to retry, or check your launcher's shortcuts.", Type.LABEL, t.inkMuted, false);
            banner.addView(retry);
        }
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(10);
        placementPanel.addView(banner, params);
    }

    private void updateSetupAvailability(boolean busy) {
        for (View row : setupRows) {
            row.setEnabled(!busy);
            row.setAlpha(busy ? 0.5f : 1f);
        }
    }

    private int drawable(String name) {
        int found = getResources().getIdentifier("ic_action_" + name, "drawable", getPackageName());
        return found == 0 ? android.R.drawable.ic_menu_view : found;
    }

    /**
     * The grid the next row goes into: the open one when it holds the same kind, else a new one
     * under what is on the page (shell-kit AdaptiveGrid; the column count follows the width).
     * Boxed choices are at least 180 dp, up to four across; flat list items at least 320 dp, up
     * to three (one on a phone, so a list never stretches across a tablet); game tiles and
     * playlist covers at least 104 dp (three across a phone). Game tiles are in a SystemShelf.
     */
    private AdaptiveGrid gridFor(int kind) {
        if (grid != null && gridKind == kind && grid.getParent() == column) return grid;
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        switch (kind) {
            case GRID_BOXES:
                grid = new AdaptiveGrid(this, 180, 4).gutter(Space.S).rowGap(Space.S);
                lp.topMargin = dp(Space.XS);
                break;
            case GRID_LIST:
                // Flat items reach into the page margin by their own padding, so their words
                // line up with the headings while their ripple runs to the edge on a phone.
                grid = new AdaptiveGrid(this, 320, 3).rowGap(0);
                lp.setMarginStart(-dp(ListItem.FLAT_INSET_DP));
                lp.setMarginEnd(-dp(ListItem.FLAT_INSET_DP));
                break;
            default:
                grid = new AdaptiveGrid(this, 104, 8).gutter(Space.M).rowGap(Space.XS).equalRowHeights(false);
                lp.topMargin = dp(Space.XS);
        }
        gridKind = kind;
        column.addView(grid, lp);
        return grid;
    }

    /** {@code view} in a frame no wider than a readable line, for text and lists that should not stretch. */
    private View readable(View view) {
        MaxWidthFrame frame = new MaxWidthFrame(this, WindowClass.READABLE_MAX_DP);
        frame.addView(view, new android.widget.FrameLayout.LayoutParams(-1, -2));
        return frame;
    }

    /** Whether {@code view} (perhaps in a {@link #readable} frame) is still on a page. */
    private static boolean onPage(View view) {
        android.view.ViewParent p = view.getParent();
        if (p instanceof MaxWidthFrame) p = ((View) p).getParent();
        return p != null;
    }

    private void section(String name) {
        grid = null;
        TextView heading = label(name, Type.TITLE, t.ink);
        heading.setPadding(0, dp(Space.L), 0, dp(Space.XS));
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        column.addView(heading);
    }

    /**
     * A boxed choice (a shortcut to add, a capture): icon, name and cue in a filled box, in a
     * grid of them (two across a phone, up to four on a tablet).
     */
    private void row(String name, String action, String glyph, String indicator, Runnable click) {
        ListItem box = new ListItem(this, t).boxed()
                .leadingIcon(drawable(glyph))
                .headline(name)
                .headlineStyle(Type.BODY, false)
                .trailingText(indicator)
                .describe(action.equals(name) ? name : action + ", " + name)
                .onClick(click);
        gridFor(GRID_BOXES).addItem(box);
        if (placementPanel != null) setupRows.add(box);
    }

    /**
     * A flat list item (rule 3, D4; M3 two-line list item): a muted 24 dp glyph, the name, what it
     * does as a muted second line, and a chevron. For places to go (Browse library, the Player
     * rows, the screens to remote-control, devices). Returns its second line (null when it has
     * none), for a caller that updates it.
     */
    private TextView flatRow(String name, String line, String glyph, String indicator, Runnable click) {
        ListItem item = new ListItem(this, t)
                .leadingIcon(drawable(glyph))
                .headline(name)
                .trailingText(indicator)
                .onClick(click);
        if (!line.equals(name)) item.supporting(line, 1);
        gridFor(GRID_LIST).addItem(item);
        if (placementPanel != null) setupRows.add(item);
        return item.supportingView();
    }

    private Button actionButton(String text, String item, Runnable click) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setContentDescription(text + ", " + item);
        button.setOnClickListener(v -> click.run());
        return button;
    }

    /** A line of text; never wider than a readable line, however wide the window. */
    private TextView label(String text, Type type, int color) {
        TextView view = t.text(this, text, type, color, false);
        view.setMaxWidth(dp(WindowClass.READABLE_MAX_DP));
        return view;
    }

    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
