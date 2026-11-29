package net.kckern.daylight.cap.quickinput.shell;

import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.ListItem;
import net.kckern.daylight.shellkit.MaxWidthFrame;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.WindowClass;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.shellkit.ShellStart;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Reads the phone's recoverable capture status without relying on notifications. */
public final class CaptureStatusActivity extends Activity {
    private static final String ID = "capture-id";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Runnable refresh = this::refresh;
    private LinearLayout content;
    private TextView summary;
    private String owner;
    private DaylightTheme t;
    private String rendered = "";
    private boolean active;
    private boolean loading;
    private boolean acting;
    /** The capture a Try again is running for: its row says "Sending…" until the answer. */
    private String actingOn;

    static void open(Context context, String owner, String id) {
        Intent intent = new Intent(context, CaptureStatusActivity.class)
                .putExtra(CaptureScope.EXTRA, owner).putExtra(ID, id);
        context.startActivity(intent);
    }

    @Override protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Never a dead end: the title bar has a back arrow (the system gesture is not always known).
        if (getActionBar() != null) getActionBar().setDisplayHomeAsUpEnabled(true);
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        owner = state == null ? getIntent().getStringExtra(CaptureScope.EXTRA)
                : state.getString(CaptureScope.EXTRA);
        t = DaylightTheme.of(this);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(t.background);
        scroll.setFillViewport(true);
        getWindow().setStatusBarColor(t.background);
        getWindow().setNavigationBarColor(t.background);
        getWindow().getDecorView().setSystemUiVisibility(t.dark ? 0 : android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                | android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        // One readable column: the window class's margins, no wider than 720 dp, centred.
        LinearLayout layout = column();
        layout.setPadding(0, CaptureUi.dp(this, Space.XL), 0, CaptureUi.dp(this, Space.XL));
        TextView heading = CaptureUi.text(this, "Captures", Type.DISPLAY, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true); // API 28; the phone floor is 26
        layout.addView(heading);
        summary = CaptureUi.text(this, "Loading captures…", Type.BODY, t.inkMuted, false);
        summary.setPadding(0, CaptureUi.dp(this, Space.XS), 0, 0);
        layout.addView(summary);
        content = column();
        // Flat rows reach into the margin so their words line up with the heading (ListItem).
        LinearLayout.LayoutParams rows = new LinearLayout.LayoutParams(-1, -2);
        rows.topMargin = CaptureUi.dp(this, Space.S);
        rows.setMarginStart(-CaptureUi.dp(this, ListItem.FLAT_INSET_DP));
        rows.setMarginEnd(-CaptureUi.dp(this, ListItem.FLAT_INSET_DP));
        layout.addView(content, rows);
        layout.addView(new android.view.View(this), new LinearLayout.LayoutParams(0, 0, 1));
        TextView done = CaptureUi.primary(this, "Done");
        done.setOnClickListener(v -> finish());
        LinearLayout.LayoutParams doneParams = new LinearLayout.LayoutParams(-1, -2);
        doneParams.topMargin = CaptureUi.dp(this, Space.XL);
        layout.addView(done, doneParams);
        TextView health = CaptureUi.link(this, "Open Health");
        health.setOnClickListener(v -> request("health", null));
        layout.addView(health, new LinearLayout.LayoutParams(-1, -2));
        scroll.addView(MaxWidthFrame.centred(this, layout, WindowClass.READABLE_MAX_DP));
        setContentView(scroll);
        ShellStart.ensure(this);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        state.putString(CaptureScope.EXTRA, owner);
        super.onSaveInstanceState(state);
    }

    @Override protected void onStart() {
        super.onStart();
        active = true;
        refresh();
    }

    /**
     * The rows stay as they were while the screen is away (audit: it blanked on every return);
     * the first answer after it comes back redraws only what changed.
     */
    @Override protected void onStop() {
        active = false;
        main.removeCallbacks(refresh);
        super.onStop();
    }

    @Override protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }

    private void clear(String message) {
        summary.setText(message);
        content.removeAllViews();
        rendered = "";
    }

    private void refresh() {
        if (!active) return;
        String current = CaptureScope.current();
        if (owner == null && current != null) owner = current;
        net.kckern.daylight.shellkit.PayloadReady.Answer up = net.kckern.daylight.shellkit.PayloadReady.now(MemoFiles.PORT);
        if (!up.ready() && current == null) {
            // A cold start: Daylight itself is starting (or could not), not the account missing.
            net.kckern.daylight.shellkit.ShellStart.ensure(this);
            clear(up.words());
        } else if (!CaptureScope.currentIs(owner)) {
            clear(current == null ? "Waiting for the capture account…" : "This capture belongs to another account.");
        } else if (!loading && !acting) {
            request("status", null);
        }
        main.removeCallbacks(refresh);
        main.postDelayed(refresh, 1000);
    }

    private void request(String operation, String id) {
        String selected = owner;
        if (acting || !CaptureScope.currentIs(selected)) return;
        boolean query = "status".equals(operation);
        if (query) loading = true;
        else {
            acting = true;
            if ("retry".equals(operation)) {
                actingOn = id;
                rendered = "";
                render(lastRows);
            }
        }
        net.kckern.daylight.shellkit.ShellStart.ensure(this);
        worker.execute(() -> {
            JSONObject response = null;
            try {
                JSONObject request = new JSONObject().put("op", operation).put("owner", selected).put("id", id);
                response = new JSONObject(PayloadPort.named(MemoFiles.PORT).call(request.toString(), 6000));
            } catch (Exception unavailable) {
                // The next refresh can read from the restarted payload.
            }
            JSONObject answer = response;
            main.post(() -> {
                if (query) loading = false;
                else {
                    acting = false;
                    if (actingOn != null) { actingOn = null; rendered = ""; }
                }
                if (!active || isFinishing()) return;
                if (!CaptureScope.currentIs(selected)) {
                    clear("Capture account changed.");
                } else if (answer == null || !answer.optBoolean("ok")) {
                    if ("status".equals(operation)) {
                        net.kckern.daylight.shellkit.PayloadReady.Answer now = net.kckern.daylight.shellkit.PayloadReady.now(MemoFiles.PORT);
                        String why = now.ready() ? "Capture status did not answer. Checking again…" : now.words();
                        // Rows already shown stay, with the reason above them.
                        if (lastRows != null && lastRows.length() > 0) summary.setText(why);
                        else clear(why);
                    }
                    else Toast.makeText(this, "This action is unavailable. Check capture status and try again.", Toast.LENGTH_SHORT).show();
                } else if ("status".equals(operation)) {
                    render(answer.optJSONArray("inputs"));
                } else if ("front".equals(answer.optString("effect"))) {
                    Intent page = new Intent().setClassName(this, "net.kckern.daylight.cap.webviewhost.shell.KioskActivity");
                    if (page.resolveActivity(getPackageManager()) != null) {
                        startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
                    }
                } else if ("toast".equals(answer.optString("effect"))) {
                    Toast.makeText(this, answer.optString("message"), Toast.LENGTH_SHORT).show();
                } else if ("replace".equals(operation)) {
                    finish();
                }
            });
        });
    }

    private JSONArray lastRows;

    private void render(JSONArray rows) {
        lastRows = rows;
        if (rows == null || rows.length() == 0) {
            clear("No captures for this account.");
            return;
        }
        String next = rows.toString();
        summary.setText("");
        if (next.equals(rendered)) return;
        rendered = next;
        summary.setText("");
        content.removeAllViews();
        String focused = getIntent().getStringExtra(ID);
        for (int pass = 0; pass < 2; pass++) {
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null) continue;
                String id = row.optString("id");
                if ((pass == 0) != id.equals(focused)) continue;
                content.addView(card(row, id));
            }
        }
    }

    /**
     * One capture as a flat row (rule 3, shell-kit ListItem): where it went, then when and what
     * became of it, and the one thing to do about it as words at the row's end (Try again,
     * Replace, View), never a pill. The row itself only shows; the words at its end are the button.
     */
    private ListItem card(JSONObject row, String id) {
        String destination = row.optString("destination");
        ListItem card = new ListItem(this, t).passive().headline(destination);
        card.headlineStyle(Type.TITLE, true);
        boolean sending = id.equals(actingOn);
        String message = sending ? "Sending…" : row.optString("message");
        String action = sending ? "" : row.optString("action");
        boolean attention = "Replace capture".equals(action) || "Retry".equals(action);
        android.text.SpannableStringBuilder lines = new android.text.SpannableStringBuilder();
        long capturedAt = row.optLong("recordedAtMs");
        String when = capturedAt > 0 ? java.text.DateFormat.getDateTimeInstance(
                java.text.DateFormat.SHORT, java.text.DateFormat.SHORT).format(new java.util.Date(capturedAt)) : "";
        if (!when.isEmpty()) lines.append(when).append('\n');
        int from = lines.length();
        lines.append(message);
        // A problem reads in the attention colour; any other state is muted (the accent is not a text colour).
        if (attention) lines.setSpan(new android.text.style.ForegroundColorSpan(t.attention), from, lines.length(), 0);
        card.supporting(lines, when.isEmpty() ? 3 : 4);
        card.describe(destination + (when.isEmpty() ? "" : ", " + when) + ", " + message);
        // The payload's action names are what it understands; the words on the button are plain.
        String label = "Replace capture".equals(action) ? "Replace" : "Retry".equals(action) ? "Try again"
                : "View in Health".equals(action) ? "View" : null;
        if (label != null) {
            TextView button = CaptureUi.textButton(this, label);
            button.setContentDescription(label + ", " + destination);
            button.setOnClickListener(v -> request("Replace capture".equals(action) ? "replace"
                    : "Retry".equals(action) ? "retry" : "view", id));
            card.trailingAction(button);
        }
        return card;
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }


    @Override public boolean onOptionsItemSelected(android.view.MenuItem item) {
        if (item.getItemId() == android.R.id.home) { finish(); return true; }
        return super.onOptionsItemSelected(item);
    }
}
