package net.kckern.daylight.cap.quickinput.shell;

import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DaylightTheme.Radius;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.shellkit.ShellStart;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Daylight in Android's share sheet: text or a link shared from any app goes to the
 * household's share router, which works out what it is (a video link plays on a screen).
 *
 * Exported, with no permission: the share sheet starts it for whatever app the owner is
 * sharing from, and no permission exists that only the share sheet holds. It takes
 * plain text only, sends nothing until the owner taps where it should go, and writes
 * the text into the same private quick-input queue a typed note uses (destinations
 * whose id is "share" or "share-…", in the payload's settings; the first is the
 * default and is the big button). The queue sends it with this install's identity,
 * retries it and shows it in Capture status, like any capture.
 */
public class ShareActivity extends Activity {
    /** How long a cold start may take before the payload answers. */
    /** Once the payload is up, how long its account binding and answer may take. */
    static final long READY_WAIT_MS = 8000;

    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "Daylight-share");
        thread.setDaemon(true);
        return thread;
    });
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout layout;
    private TextView status;
    private String text;
    private boolean sending;

    /** Where a destination stands in the sheet's list (the payload's ShareDestinations groups). */
    enum Group {
        PHONE, AVAILABLE, OFF;

        static Group of(String word) {
            if ("phone".equals(word)) return PHONE;
            if ("off".equals(word)) return OFF;
            return AVAILABLE;
        }
    }

    /** One place a share may go. */
    static final class Target {
        final String id;
        final String label;
        final Group group;
        /** The registry's device type, for an icon; "" when unknown. */
        final String type;
        /** The one the sheet starts on: the last one used, else the default. */
        final boolean preselected;
        Target(String id, String label) { this(id, label, Group.AVAILABLE, "", false); }
        Target(String id, String label, Group group, String type, boolean preselected) {
            this.id = id;
            this.label = label;
            this.group = group;
            this.type = type;
            this.preselected = preselected;
        }
    }

    /** The text a share carries, within the intake's limit, or null when there is none. */
    static String sharedText(String extraText, String subject) {
        String body = extraText != null && !extraText.trim().isEmpty() ? extraText
                : (subject != null && !subject.trim().isEmpty() ? subject : null);
        if (body == null) return null;
        if (TextDraft.body(body) != null) return body;
        // Over the limit: keep the start (a link comes first or near it).
        int take = TextDraft.accepted(0, body, 0, body.length(), TextDraft.MAX_BYTES);
        String cut = body.substring(0, take);
        return TextDraft.body(cut) == null ? null : cut;
    }

    /**
     * The payload's answer to share-destinations, read in full: This phone first, then the
     * available screens, then the off ones, each with its group and whether it is preselected.
     * An older answer (share-targets: ids and labels) reads as all available. Empty when the
     * payload refused or the answer is not one.
     */
    static List<Target> destinations(String answer) {
        List<Target> out = new ArrayList<>();
        try {
            JSONObject reply = new JSONObject(answer);
            if (!reply.optBoolean("ok")) return out;
            JSONArray list = reply.optJSONArray("destinations");
            boolean old = list == null;
            if (old) list = reply.optJSONArray("targets");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject t = list.optJSONObject(i);
                String id = t == null ? null : MemoFiles.dest(t.optString("id"));
                String label = t == null ? null : MemoFiles.label(t.optString("label"));
                if (id == null) continue;
                out.add(new Target(id, label == null ? id : label, old ? Group.AVAILABLE : Group.of(t.optString("group")),
                        old ? "" : t.optString("type"), !old && t.optBoolean("preselected")));
            }
        } catch (org.json.JSONException unreadable) {
            out.clear();
        }
        return out;
    }

    /**
     * What this sheet can queue today: everything but This phone (playing on the phone has no send
     * path until the phone player takes a share), the preselected one first and the rest in the
     * payload's order. The first is the big button.
     */
    static List<Target> targets(String answer) {
        List<Target> queueable = new ArrayList<>(), out = new ArrayList<>();
        for (Target t : destinations(answer)) if (t.group != Group.PHONE) queueable.add(t);
        for (Target t : queueable) if (t.preselected && out.isEmpty()) out.add(t);
        for (Target t : queueable) if (!out.contains(t)) out.add(t);
        return out;
    }

    @Override protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        Intent intent = getIntent();
        boolean plainText = intent != null && Intent.ACTION_SEND.equals(intent.getAction())
                && intent.getType() != null && intent.getType().startsWith("text/");
        text = plainText ? sharedText(stringExtra(intent, Intent.EXTRA_TEXT), stringExtra(intent, Intent.EXTRA_SUBJECT)) : null;
        if (text == null) {
            say("Nothing to share");
            finish();
            return;
        }
        build();
        ShellStart.ensure(this);
        worker.execute(this::loadTargets);
    }

    private static String stringExtra(Intent intent, String name) {
        CharSequence value = intent.getCharSequenceExtra(name);
        return value == null ? null : value.toString();
    }

    private void build() {
        layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = CaptureUi.dp(this, 20);
        layout.setPadding(pad, pad, pad, pad / 2);
        DaylightTheme t = DaylightTheme.of(this);
        layout.setBackgroundColor(t.background);
        TextView heading = CaptureUi.text(this, "Share", Type.HEADLINE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true); // API 28; the phone floor is 26
        layout.addView(heading);
        status = CaptureUi.text(this, "Getting ready…", Type.BODY, t.inkMuted, false);
        layout.addView(status);
        setContentView(layout);
        getWindow().setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    /**
     * Waits for the payload (a cold start loads it, as long as the loader gives it), then for
     * its account binding, then asks where shares may go. "Starting Daylight…" shows meanwhile.
     */
    private void loadTargets() {
        if (!net.kckern.daylight.shellkit.PayloadReady.now(MemoFiles.PORT).ready()) {
            main.post(() -> { if (!isFinishing()) status.setText(net.kckern.daylight.shellkit.PayloadReady.STARTING); });
        }
        net.kckern.daylight.shellkit.PayloadReady.Answer up = net.kckern.daylight.shellkit.PayloadReady.await(MemoFiles.PORT);
        if (!up.ready()) {
            main.post(() -> {
                if (isFinishing() || isDestroyed()) return;
                status.setText(up.state == net.kckern.daylight.shellkit.PayloadReady.State.FAILED ? up.words()
                        : "Still starting up. Share again in a moment.");
                addClose();
            });
            return;
        }
        long until = System.currentTimeMillis() + READY_WAIT_MS;
        String owner = null;
        while (owner == null && System.currentTimeMillis() < until) {
            owner = CaptureScope.current();
            if (owner == null) {
                try { Thread.sleep(150); } catch (InterruptedException stop) { return; }
            }
        }
        List<Target> found = new ArrayList<>();
        if (owner != null) {
            try {
                String request = new JSONObject().put("op", "share-destinations").put("owner", owner).toString();
                found = targets(PayloadPort.named(MemoFiles.PORT).call(request, Math.max(1000, until - System.currentTimeMillis())));
            } catch (Exception unavailable) {
                found = new ArrayList<>();
            }
        }
        String selectedOwner = owner;
        List<Target> selected = found;
        main.post(() -> show(selectedOwner, selected));
    }

    private void show(String owner, List<Target> targets) {
        if (isFinishing() || isDestroyed()) return;
        if (owner == null) {
            status.setText("Sharing isn't set up on this phone yet.");
            addClose();
            return;
        }
        if (targets.isEmpty()) {
            status.setText("Sharing has no destination on this phone.");
            addClose();
            return;
        }
        status.setText(preview(text));
        // Where it goes is a choice (chips, the default chosen); Send is the one primary (D10, D11).
        final Target[] chosen = { targets.get(0) };
        TextView sendButton = CaptureUi.primary(this, "Send to " + chosen[0].label);
        if (targets.size() > 1) {
            android.widget.HorizontalScrollView strip = new android.widget.HorizontalScrollView(this);
            strip.setHorizontalScrollBarEnabled(false);
            LinearLayout chips = new LinearLayout(this);
            List<TextView> all = new ArrayList<>();
            for (Target target : targets) {
                TextView chip = CaptureUi.chip(this, target.label, target == chosen[0]);
                chip.setContentDescription("Send to " + target.label);
                chip.setOnClickListener(v -> {
                    chosen[0] = target;
                    for (TextView c : all) CaptureUi.styleChip(this, c, c == chip);
                    sendButton.setText("Send to " + target.label);
                });
                all.add(chip);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMarginEnd(CaptureUi.dp(this, 8));
                chips.addView(chip, lp);
            }
            strip.addView(chips);
            LinearLayout.LayoutParams stripParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            stripParams.topMargin = CaptureUi.dp(this, 16);
            layout.addView(strip, stripParams);
        }
        sendButton.setOnClickListener(v -> send(owner, chosen[0]));
        LinearLayout.LayoutParams big = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        big.topMargin = CaptureUi.dp(this, 16);
        layout.addView(sendButton, big);
        addClose();
    }

    private void addClose() {
        TextView close = CaptureUi.link(this, "Cancel");
        close.setOnClickListener(v -> finish());
        layout.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    /** The first line of what is shared, short: enough to see it is the right thing. */
    static String preview(String shared) {
        String line = shared.trim().split("\\R", 2)[0];
        return line.length() > 80 ? line.substring(0, 79) + "…" : line;
    }

    private void send(String owner, Target target) {
        if (sending || !CaptureScope.currentIs(owner)) return;
        sending = true;
        status.setText("Sending to " + target.label + "…");
        String body = text;
        worker.execute(() -> {
            boolean queued = false;
            try {
                CaptureDraftStore store = new CaptureDraftStore(getFilesDir(), owner);
                CaptureDraftStore.Draft draft = store.create(target.id, target.label, CaptureDraftStore.Kind.TEXT);
                store.writeText(draft.id, new String(TextDraft.body(body), StandardCharsets.UTF_8));
                queued = store.sendForCurrentOwner(draft.id);
                if (queued) CaptureFiles.tellPayload(this);
            } catch (IOException | RuntimeException failed) {
                queued = false;
            }
            boolean ok = queued;
            main.post(() -> {
                if (ok) {
                    rememberLater(owner, target);
                    say("Sent to " + target.label);
                    finish();
                } else {
                    sending = false;
                    status.setText("Could not queue the share. Try again.");
                }
            });
        });
    }

    /** Tells the payload where this went, so the next sheet starts there. Best effort: it never blocks the sheet. */
    private void rememberLater(String owner, Target target) {
        Thread t = new Thread(() -> {
            try {
                PayloadPort.named(MemoFiles.PORT).call(new JSONObject().put("op", "share-remember").put("owner", owner)
                        .put("id", target.id).toString(), 3000);
            } catch (Exception ignored) { /* the sheet still starts on the default */ }
        }, "Daylight-share-remember");
        t.setDaemon(true);
        t.start();
    }

    @Override protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }

    private void say(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show();
    }
}
