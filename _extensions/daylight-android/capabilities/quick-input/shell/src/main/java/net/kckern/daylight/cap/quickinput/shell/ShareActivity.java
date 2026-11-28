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
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.shellkit.ShareHandoff;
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
 * The share sheet: a link shared from another app, shown as a bottom sheet over it. The shared
 * video's thumbnail, title, channel and length come first (a skeleton until the backend's preview
 * lands; with no preview, the first line of the text), then where it should play (This phone, the
 * live screens, the off ones folded under "Off · N"), the last one used already chosen, and one
 * primary action, "Play on <label>".
 *
 * One tap sends. When the household is reachable the share goes straight to its route (the
 * payload's share-send), and Now playing opens on the job it got (ShareHandoff). When it is not,
 * the text goes into the same private quick-input queue a typed note uses, and the sheet says
 * "Saved · sending when online". A share the backend refuses (too old, not a video) is said in
 * plain words and the sheet stays open. Nothing is sent until the owner taps.
 *
 * Exported, with no permission: the share sheet starts it for whatever app the owner is
 * sharing from, and no permission exists that only the share sheet holds. It takes plain text
 * only. The state is {@link ShareSheetState}; this class draws it.
 */
public class ShareActivity extends Activity {
    /** How long a cold start may take before the payload answers. */
    /** Once the payload is up, how long its account binding and answer may take. */
    static final long READY_WAIT_MS = 8000;

    /** How long the preview may take before the sheet settles on the text's first line. */
    static final long PREVIEW_WAIT_MS = 3500;
    /** The payload's own budget for a send, plus the call's overhead. */
    static final long SEND_WAIT_MS = 20_000;

    private final ExecutorService worker = Executors.newFixedThreadPool(3, task -> {
        Thread thread = new Thread(task, "Daylight-share");
        thread.setDaemon(true);
        return thread;
    });
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout layout;
    private String text;
    private String owner;
    private ShareSheetState state;
    private String status = "Getting ready…";
    private boolean offOpen;
    private Bitmap thumbnail;
    private String thumbnailFor;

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

    /** "live" for a fresh list; anything else (the cache, the device file's line, an older answer) is a kept one. */
    static String sourceOf(String answer) {
        try {
            JSONObject reply = new JSONObject(answer);
            return reply.has("destinations") ? reply.optString("source", "live") : "cache";
        } catch (org.json.JSONException unreadable) {
            return "cache";
        }
    }

    static int offCount(List<Target> list) {
        int n = 0;
        for (Target t : list) if (t.group == Group.OFF) n++;
        return n;
    }

    /** The primary action's words: where it plays. */
    static String playLabel(Target t) {
        return t.group == Group.PHONE ? "Play on this phone" : "Play on " + t.label;
    }

    /** 754 as "12:34", 3723 as "1:02:03"; "" for no length. */
    static String duration(int sec) {
        if (sec <= 0) return "";
        int h = sec / 3600, m = sec % 3600 / 60, s = sec % 60;
        return h > 0 ? String.format(java.util.Locale.ROOT, "%d:%02d:%02d", h, m, s) : String.format(java.util.Locale.ROOT, "%d:%02d", m, s);
    }

    /** The preview's second line: the channel and the length. */
    static String byline(String channel, int durationSec) {
        String c = channel == null ? "" : channel.trim(), d = duration(durationSec);
        if (c.isEmpty()) return d;
        return d.isEmpty() ? c : c + " · " + d;
    }

    /** What a refused or failed share says, in plain words. */
    static String failureWords(String reason) {
        if ("stale".equals(reason)) return "That link is too old to play";
        if ("no_video".equals(reason) || "unusable".equals(reason)) return "That isn’t a video link";
        if ("phone_unsupported".equals(reason)) return "This phone isn’t supported by the server yet";
        return "Couldn’t send that. Try again.";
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
        state = new ShareSheetState(System::currentTimeMillis, PREVIEW_WAIT_MS);
        build();
        render();
        ShellStart.ensure(this);
        worker.execute(this::load);
        main.postDelayed(this::tick, PREVIEW_WAIT_MS + 50);
    }

    private static String stringExtra(Intent intent, String name) {
        CharSequence value = intent.getCharSequenceExtra(name);
        return value == null ? null : value.toString();
    }

    private void build() {
        DaylightTheme t = DaylightTheme.of(this);
        layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = CaptureUi.dp(this, 20);
        layout.setPadding(pad, CaptureUi.dp(this, 12), pad, pad / 2);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(layout);
        setContentView(scroll);
        android.view.Window w = getWindow();
        float r = t.radius(Radius.LARGE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(t.surface);
        bg.setCornerRadii(new float[] { r, r, r, r, 0, 0, 0, 0 });
        w.setBackgroundDrawable(bg);
        w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        w.setGravity(Gravity.BOTTOM);
    }

    // ── loading ───────────────────────────────────────────────────────────────

    private boolean fatal;

    /**
     * Waits for the payload (a cold start loads it, as long as the loader gives it), then for its
     * account binding, then asks for the preview and where shares may go, together.
     */
    private void load() {
        if (!net.kckern.daylight.shellkit.PayloadReady.now(MemoFiles.PORT).ready()) {
            main.post(() -> { status = net.kckern.daylight.shellkit.PayloadReady.STARTING; render(); });
        }
        net.kckern.daylight.shellkit.PayloadReady.Answer up = net.kckern.daylight.shellkit.PayloadReady.await(MemoFiles.PORT);
        if (!up.ready()) {
            main.post(() -> stop(up.state == net.kckern.daylight.shellkit.PayloadReady.State.FAILED ? up.words()
                    : "Still starting up. Share again in a moment."));
            return;
        }
        long until = System.currentTimeMillis() + READY_WAIT_MS;
        String who = null;
        while (who == null && System.currentTimeMillis() < until) {
            who = CaptureScope.current();
            if (who == null) {
                try { Thread.sleep(150); } catch (InterruptedException cancelled) { return; }
            }
        }
        if (who == null) {
            main.post(() -> stop("Sharing isn’t set up on this phone yet."));
            return;
        }
        final String scope = who;
        main.post(() -> owner = scope);
        try {
            worker.execute(() -> loadPreview(scope));
        } catch (RuntimeException closed) {
            return;
        }
        List<Target> found = new ArrayList<>();
        String source = "live";
        try {
            String request = new JSONObject().put("op", "share-destinations").put("owner", scope).toString();
            String answer = PayloadPort.named(MemoFiles.PORT).call(request, Math.max(1000, until - System.currentTimeMillis()));
            found = destinations(answer);
            source = sourceOf(answer);
        } catch (Exception unavailable) {
            found = new ArrayList<>();
        }
        final List<Target> list = found;
        final String how = source;
        main.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (list.isEmpty()) { stop("Sharing has no destination on this phone."); return; }
            if (state.destinationsLoaded(list, how)) render();
        });
    }

    private void loadPreview(String scope) {
        ShareAnswers.Preview p = null;
        try {
            String request = new JSONObject().put("op", "share-preview").put("owner", scope).put("text", text).toString();
            p = ShareAnswers.preview(PayloadPort.named(MemoFiles.PORT).call(request, PREVIEW_WAIT_MS + 1000));
        } catch (Exception unavailable) {
            p = null;
        }
        final ShareAnswers.Preview got = p;
        main.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            boolean changed = got == null ? state.previewFailed()
                    : state.previewArrived(got.title, got.channel, got.thumbnail, got.durationSec);
            if (changed) render();
        });
    }

    private void tick() {
        if (isFinishing() || isDestroyed()) return;
        if (state.tick()) render();
    }

    private void stop(String words) {
        if (isFinishing() || isDestroyed()) return;
        fatal = true;
        status = words;
        state.previewFailed();
        render();
    }

    // ── drawing ───────────────────────────────────────────────────────────────

    private void render() {
        if (layout == null || isFinishing() || isDestroyed()) return;
        DaylightTheme t = DaylightTheme.of(this);
        layout.removeAllViews();
        layout.addView(previewBlock(t));
        if (fatal) {
            layout.addView(spaced(CaptureUi.text(this, status, Type.BODY, t.inkMuted, false), 16));
            addCancel();
            return;
        }
        if (state.destinationsState() == ShareSheetState.Destinations.LOADING) {
            layout.addView(spaced(CaptureUi.text(this, status, Type.BODY, t.inkMuted, false), 16));
        } else {
            addDestinations(t);
            if (state.destinationsState() == ShareSheetState.Destinations.OFFLINE_CACHE) {
                layout.addView(spaced(CaptureUi.text(this, "Can’t reach home. This list is from last time.", Type.LABEL, t.inkMuted, false), 8));
            }
        }
        if (state.send() == ShareSheetState.Send.FAILED) {
            TextView why = CaptureUi.text(this, failureWords(state.failure()), Type.BODY, t.attention, true);
            why.setContentDescription(failureWords(state.failure()));
            layout.addView(spaced(why, 12));
        }
        addPrimary(t);
        addCancel();
    }

    private View spaced(View v, int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = CaptureUi.dp(this, topDp);
        v.setLayoutParams(lp);
        return v;
    }

    private View previewBlock(DaylightTheme t) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        ShareSheetState.Preview kind = state.preview();
        if (kind == ShareSheetState.Preview.NONE) {
            TextView line = CaptureUi.text(this, preview(text), Type.BODY, t.ink, true);
            line.setMaxLines(2);
            line.setEllipsize(android.text.TextUtils.TruncateAt.END);
            row.addView(line, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            return row;
        }
        int w = CaptureUi.dp(this, 120), h = CaptureUi.dp(this, 68);
        ImageView thumb = new ImageView(this);
        thumb.setScaleType(ImageView.ScaleType.CENTER_CROP);
        GradientDrawable fill = DaylightTheme.round(t.surfaceVariant, t.radius(Radius.SMALL));
        thumb.setBackground(fill);
        thumb.setClipToOutline(true);
        thumb.setContentDescription("Video thumbnail");
        thumb.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        if (kind == ShareSheetState.Preview.READY && thumbnail != null && state.thumbnail() != null && state.thumbnail().equals(thumbnailFor)) {
            thumb.setImageBitmap(thumbnail);
        }
        row.addView(thumb, new LinearLayout.LayoutParams(w, h));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPaddingRelative(CaptureUi.dp(this, 14), 0, 0, 0);
        if (kind == ShareSheetState.Preview.LOADING) {
            words.addView(bar(t, 0, 16));
            words.addView(spaced(bar(t, 0.6f, 12), 8));
            words.setContentDescription("Loading the video’s details");
        } else {
            String title = state.title() != null ? state.title() : preview(text);
            TextView name = CaptureUi.text(this, title, Type.BODY, t.ink, true);
            name.setMaxLines(2);
            name.setEllipsize(android.text.TextUtils.TruncateAt.END);
            words.addView(name);
            String by = byline(state.channel(), state.durationSec());
            if (!by.isEmpty()) {
                TextView sub = CaptureUi.text(this, by, Type.LABEL, t.inkMuted, false);
                sub.setMaxLines(1);
                sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
                words.addView(sub);
            }
        }
        row.addView(words, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (kind == ShareSheetState.Preview.READY && state.thumbnail() != null && !state.thumbnail().equals(thumbnailFor)) loadThumbnail(state.thumbnail());
        return row;
    }

    /** A skeleton line: a muted bar, full width or a fraction of it. */
    private View bar(DaylightTheme t, float fraction, int heightDp) {
        View bar = new View(this);
        bar.setBackground(DaylightTheme.round(t.surfaceVariant, CaptureUi.dp(this, 4)));
        int width = fraction <= 0 ? ViewGroup.LayoutParams.MATCH_PARENT : Math.round(CaptureUi.dp(this, 160) * fraction);
        bar.setLayoutParams(new LinearLayout.LayoutParams(width, CaptureUi.dp(this, heightDp)));
        bar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return bar;
    }

    private void addDestinations(DaylightTheme t) {
        List<Target> all = state.targets();
        Target chosen = state.chosen();
        boolean sending = state.send() == ShareSheetState.Send.SENDING;
        List<Target> available = new ArrayList<>(), off = new ArrayList<>();
        Target phone = null;
        for (Target target : all) {
            if (target.group == Group.PHONE) phone = target;
            else if (target.group == Group.OFF) off.add(target);
            else available.add(target);
        }
        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        if (phone != null) list.addView(destinationRow(t, phone, chosen, sending));
        if (!available.isEmpty()) {
            TextView head = CaptureUi.text(this, "Available", Type.LABEL, t.inkMuted, true);
            head.setPadding(0, CaptureUi.dp(this, 12), 0, CaptureUi.dp(this, 4));
            if (Build.VERSION.SDK_INT >= 28) head.setAccessibilityHeading(true);
            list.addView(head);
            for (Target target : available) list.addView(destinationRow(t, target, chosen, sending));
        }
        if (!off.isEmpty()) {
            boolean open = offOpen || (chosen != null && chosen.group == Group.OFF);
            TextView fold = CaptureUi.text(this, "Off · " + off.size(), Type.BODY, t.inkMuted, false);
            fold.setMinHeight(CaptureUi.dp(this, 48));
            fold.setGravity(Gravity.CENTER_VERTICAL);
            fold.setBackground(t.pressable(null));
            fold.setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, R.drawable.ic_share_expand, 0);
            fold.setCompoundDrawableTintList(android.content.res.ColorStateList.valueOf(t.inkMuted));
            fold.setContentDescription("Off, " + off.size() + (open ? ", shown" : ", hidden. Show them. A share wakes a screen that is off."));
            fold.setOnClickListener(v -> { offOpen = !offOpen; render(); });
            net.kckern.daylight.shellkit.UiTelemetry.tag(fold, "share.off");
            list.addView(fold);
            if (open) for (Target target : off) list.addView(destinationRow(t, target, chosen, sending));
        }
        layout.addView(spaced(list, 12));
    }

    private int iconFor(Target target) {
        if (target.group == Group.PHONE) return R.drawable.ic_share_phone;
        if (target.type.equals("speaker")) return R.drawable.ic_share_speaker;
        if (target.type.contains("tablet")) return R.drawable.ic_share_tablet;
        return R.drawable.ic_share_tv;
    }

    private View destinationRow(DaylightTheme t, Target target, Target chosen, boolean sending) {
        boolean on = chosen != null && chosen.id.equals(target.id);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(CaptureUi.dp(this, 52));
        row.setBackground(t.pressable(null));
        ImageView icon = new ImageView(this);
        icon.setImageResource(iconFor(target));
        icon.setImageTintList(android.content.res.ColorStateList.valueOf(on ? t.primary : t.inkMuted));
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        row.addView(icon, new LinearLayout.LayoutParams(CaptureUi.dp(this, 24), CaptureUi.dp(this, 24)));
        TextView name = CaptureUi.text(this, target.label, Type.BODY, t.ink, on);
        name.setPaddingRelative(CaptureUi.dp(this, 16), 0, 0, 0);
        row.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (on) {
            ImageView check = new ImageView(this);
            check.setImageResource(R.drawable.ic_share_check);
            check.setImageTintList(android.content.res.ColorStateList.valueOf(t.primary));
            check.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            row.addView(check, new LinearLayout.LayoutParams(CaptureUi.dp(this, 24), CaptureUi.dp(this, 24)));
        }
        row.setContentDescription(on ? target.label + ", selected" : "Play on " + target.label);
        row.setClickable(!sending);
        row.setEnabled(!sending);
        row.setOnClickListener(v -> { if (state.choose(target.id)) render(); });
        net.kckern.daylight.shellkit.UiTelemetry.tag(row, "share.dest." + (target.group == Group.PHONE ? "phone" : target.id));
        return row;
    }

    private void addPrimary(DaylightTheme t) {
        Target chosen = state.chosen();
        boolean sending = state.send() == ShareSheetState.Send.SENDING;
        String label = sending ? "Sending…" : chosen == null ? "Getting ready…" : playLabel(chosen);
        TextView primary = CaptureUi.primary(this, label);
        boolean live = !sending && state.canSend();
        primary.setAlpha(live ? 1f : 0.5f);
        primary.setEnabled(live);
        primary.setContentDescription(label);
        primary.setOnClickListener(v -> send());
        net.kckern.daylight.shellkit.UiTelemetry.tag(primary, "share.send");
        layout.addView(spaced(primary, 16));
    }

    private void addCancel() {
        TextView close = CaptureUi.link(this, "Cancel");
        close.setOnClickListener(v -> finish());
        layout.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    /** The first line of what is shared, short: enough to see it is the right thing. */
    static String preview(String shared) {
        String line = shared.trim().split("\\R", 2)[0];
        return line.length() > 80 ? line.substring(0, 79) + "…" : line;
    }

    // ── thumbnail ─────────────────────────────────────────────────────────────

    private void loadThumbnail(String url) {
        thumbnailFor = url;
        thumbnail = null;
        try {
            worker.execute(() -> {
                Bitmap bitmap = fetchThumbnail(url);
                main.post(() -> {
                    if (bitmap == null || isFinishing() || isDestroyed() || !url.equals(thumbnailFor)) return;
                    thumbnail = bitmap;
                    if (state.send() != ShareSheetState.Send.SENT) render();
                });
            });
        } catch (RuntimeException closed) {
            // The sheet is closing.
        }
    }

    /** A small picture from an https address, or null. Never more than 2 MB, and never an address that is not https. */
    static Bitmap fetchThumbnail(String address) {
        if (address == null || !address.regionMatches(true, 0, "https://", 0, 8)) return null;
        java.net.HttpURLConnection c = null;
        try {
            c = (java.net.HttpURLConnection) new java.net.URL(address).openConnection();
            c.setConnectTimeout(4000);
            c.setReadTimeout(4000);
            c.setInstanceFollowRedirects(false);
            if (c.getResponseCode() != 200) return null;
            java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream in = c.getInputStream()) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) > 0) {
                    buffer.write(chunk, 0, n);
                    if (buffer.size() > 2 * 1024 * 1024) return null;
                }
            }
            byte[] bytes = buffer.toByteArray();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            BitmapFactory.Options decode = new BitmapFactory.Options();
            decode.inSampleSize = Math.max(1, bounds.outWidth / 480);
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decode);
        } catch (Exception | OutOfMemoryError unavailable) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // ── sending ───────────────────────────────────────────────────────────────

    private void send() {
        if (owner == null || !CaptureScope.currentIs(owner) || !state.beginSend()) return;
        final Target target = state.chosen();
        final String who = owner;
        final String body = text;
        final ShareAnswers.Preview shown = state.preview() == ShareSheetState.Preview.READY
                ? new ShareAnswers.Preview(state.title(), state.channel(), state.thumbnail(), state.durationSec()) : null;
        net.kckern.daylight.shellkit.UiTelemetry.event("Share", "share.send", new JSONObject());
        render();
        worker.execute(() -> {
            ShareAnswers.Send result;
            CaptureDraftStore store = new CaptureDraftStore(getFilesDir(), who);
            CaptureDraftStore.Draft draft;
            try {
                draft = store.create(target.id, target.label, CaptureDraftStore.Kind.TEXT);
                store.writeText(draft.id, new String(TextDraft.body(body), StandardCharsets.UTF_8));
            } catch (IOException | RuntimeException failed) {
                main.post(() -> sendEnded(target, null, null, false, "other"));
                return;
            }
            try {
                String request = new JSONObject().put("op", "share-send").put("owner", who).put("destinationId", target.id)
                        .put("text", body).put("inputId", draft.id).toString();
                result = ShareAnswers.send(PayloadPort.named(MemoFiles.PORT).call(request, SEND_WAIT_MS));
            } catch (Exception unavailable) {
                result = new ShareAnswers.Send(ShareAnswers.Kind.QUEUED, null, null, null);
            }
            if (result.kind == ShareAnswers.Kind.QUEUED) {
                boolean queued;
                try {
                    queued = store.sendForCurrentOwner(draft.id);
                    if (queued) CaptureFiles.tellPayload(this);
                } catch (IOException | RuntimeException failed) {
                    queued = false;
                }
                final boolean ok = queued;
                main.post(() -> sendEnded(target, null, shown, ok, ok ? null : "other"));
                return;
            }
            // Sent, or refused for good: the draft has done its job.
            try { store.discard(draft.id, true); } catch (IOException | RuntimeException keep) { /* the capture list shows it */ }
            final ShareAnswers.Send r = result;
            main.post(() -> sendEnded(target, r, shown, r.kind == ShareAnswers.Kind.SENT, r.reason));
        });
    }

    /**
     * The send came back. {@code answer} is null when the share was queued (or could not be).
     * Sent: remember the destination, open Now playing on the job, close. Queued: the same, with
     * a toast. Refused or failed: the reason, and the sheet stays.
     */
    private void sendEnded(Target target, ShareAnswers.Send answer, ShareAnswers.Preview shown, boolean ok, String reason) {
        if (isFinishing() || isDestroyed()) return;
        if (answer == null && ok) {
            state.queuedOffline();
            rememberLater(owner, target);
            say("Saved · sending when online");
            finish();
            return;
        }
        if (answer != null && answer.kind == ShareAnswers.Kind.SENT) {
            state.sent(answer.jobId, answer.target);
            rememberLater(owner, target);
            Intent handoff = answer.jobId == null || !ShareHandoff.installed(this) ? null
                    : ShareHandoff.intent(this, answer.jobId, answer.target, shown == null ? null : shown.title,
                            shown == null ? null : shown.thumbnail, shown == null ? null : shown.channel,
                            shown == null ? -1 : shown.durationSec);
            boolean opened = false;
            if (handoff != null) {
                try { startActivity(handoff); opened = true; } catch (RuntimeException noScreen) { opened = false; }
            }
            if (!opened) say("Sent to " + target.label);
            finish();
            return;
        }
        state.failed(reason == null ? "other" : reason);
        render();
    }

    /** Tells the payload where this went, so the next sheet starts there. Best effort: it never blocks the sheet. */
    private void rememberLater(String who, Target target) {
        if (who == null) return;
        Thread t = new Thread(() -> {
            try {
                PayloadPort.named(MemoFiles.PORT).call(new JSONObject().put("op", "share-remember").put("owner", who)
                        .put("id", target.id).toString(), 3000);
            } catch (Exception ignored) { /* the sheet still starts on the default */ }
        }, "Daylight-share-remember");
        t.setDaemon(true);
        t.start();
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        super.onDestroy();
    }

    private void say(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show();
    }
}
