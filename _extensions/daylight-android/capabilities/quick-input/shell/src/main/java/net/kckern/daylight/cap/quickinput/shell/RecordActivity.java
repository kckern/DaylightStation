package net.kckern.daylight.cap.quickinput.shell;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.Intent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.Window;
import android.widget.Button;
import android.widget.Chronometer;
import android.widget.LinearLayout;
import android.widget.ImageButton;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import net.kckern.daylight.shellkit.AdaptiveSheet;
import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.WindowClass;

import java.io.IOException;

/** Captures, reviews and explicitly sends private phone voice drafts. */
public class RecordActivity extends Activity {
    /** Set by the recording's notification: show the screen, do not treat the open as a tap. */
    static final String EXTRA_SHOW = "show";
    private static final int REQUEST_PERMISSIONS = 1;
    private static final String PREFS = "daylight_memo";
    private static final String ASKED_NOTIFICATIONS = "asked_notifications";
    static final String NOTIFICATIONS_OFF = "Notifications are off for this app. "
            + "You can send or cancel this recording here.";

    private final Handler main = new Handler(Looper.getMainLooper());
    private CaptureDraftStore store;
    private String owner;
    private boolean receiverRegistered;
    private final DraftDiscard confirmation = new DraftDiscard();
    private AlertDialog discardDialog;
    private CaptureDraftStore.Draft draft;
    private TextView status;
    private TextView hint;
    private Chronometer clock;
    private DaylightTheme t;
    /** The one big control: record when idle, send while recording or with a saved draft. */
    private RecordButton stop;
    private TextView resume;
    private TextView discard;
    private WaveView wave;
    private final Runnable meter = new Runnable() {
        @Override public void run() {
            if (!active() || wave == null) return;
            wave.push(MemoRecorderService.level());
            main.postDelayed(this, 60);
        }
    };
    private MediaPlayer player;
    private String destination;
    private String destinationLabel = "Journal";
    private boolean asking;
    private boolean waitingForMic;
    private boolean beginOnResume;
    private boolean resumed;
    /** Set while a recreated screen waits for Daylight to confirm its account. */
    private Bundle deferredState;
    private TextView checkingLine;
    private final CaptureScopeWait bindingWait = new CaptureScopeWait();
    private boolean requested;
    private boolean seenRecording;
    private boolean sending;
    private boolean completed;
    /** The saved line is up (CaptureUi.saved): it closes the screen itself. */
    private boolean holdingOutcome;
    private final Runnable watch = this::refresh;
    private final BroadcastReceiver screenOff = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            waitingForMic = beginOnResume = false;
            pauseCapture();
        }
    };

    @Override protected void attachBaseContext(Context base) {
        super.attachBaseContext(DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        setFinishOnTouchOutside(false);
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        owner = getIntent().getStringExtra(CaptureScope.EXTRA);
        if (CaptureScope.valid(owner) && CaptureScope.current() == null) {
            // Daylight has not confirmed the account yet: recreated after Android stopped the
            // app (the recording is on disk), or a shortcut tapped while the app cold-starts.
            // Wait for it to start and confirm the account (onResume), then open. A fresh
            // launch defers an empty state, which begin() is handed back as none.
            deferredState = savedInstanceState != null ? savedInstanceState : new Bundle();
            checkingLine = CaptureUi.checking(this, net.kckern.daylight.shellkit.PayloadReady.STARTING);
            setContentView(checkingLine);
            present();
            return;
        }
        if (!CaptureScope.currentIs(owner)) {
            say(CaptureScopeWait.UNAVAILABLE);
            finish();
            return;
        }
        begin(savedInstanceState);
    }

    /** The screen proper, once the capture's account is confirmed. */
    private void begin(Bundle savedInstanceState) {
        store = new CaptureDraftStore(getFilesDir(), owner);
        registerReceiver(screenOff, new IntentFilter(Intent.ACTION_SCREEN_OFF));
        receiverRegistered = true;
        if (savedInstanceState != null) {
            asking = savedInstanceState.getBoolean("asking");
            waitingForMic = savedInstanceState.getBoolean("mic");
            beginOnResume = savedInstanceState.getBoolean("begin");
        }
        open(getIntent(), savedInstanceState == null ? null : savedInstanceState.getString("draft"),
                savedInstanceState == null);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (deferredState != null) { state.putAll(deferredState); return; }
        state.putBoolean("asking", asking);
        state.putBoolean("mic", waitingForMic);
        state.putBoolean("begin", beginOnResume);
        if (draft != null) state.putString("draft", draft.id);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (completed || isFinishing()) return;
        String nextOwner = intent.getStringExtra(CaptureScope.EXTRA);
        if (!CaptureScope.currentIs(nextOwner)) return;
        boolean notification = intent.getBooleanExtra(EXTRA_SHOW, false);
        String target = MemoFiles.dest(intent.getStringExtra(MemoFiles.EXTRA_DEST));
        if (notification) {
            String shown = intent.getStringExtra(MemoRecorderService.EXTRA_DRAFT);
            if (shown == null || draft != null && draft.id.equals(shown)) return;
        } else if (nextOwner.equals(owner) && CaptureDraftStore.sameDestination(target, destination, true)) {
            return;
        }
        invalidateDiscard();
        pauseCapture();
        stopPlayback();
        owner = nextOwner;
        store = new CaptureDraftStore(getFilesDir(), owner);
        waitingForMic = beginOnResume = requested = seenRecording = sending = false;
        main.removeCallbacks(watch);
        setIntent(intent);
        open(intent, null, false);
    }

    private void open(Intent intent, String restoredId, boolean autoStart) {
        destination = MemoFiles.dest(intent.getStringExtra(MemoFiles.EXTRA_DEST));
        String label = MemoFiles.label(intent.getStringExtra(MemoFiles.EXTRA_LABEL));
        destinationLabel = label == null ? "Journal" : label;
        draft = null;
        try {
            store.recoverAudio(MemoRecorderService.activeId(), MemoRecorderService::playable);
            String notificationId = intent.getStringExtra(MemoRecorderService.EXTRA_DRAFT);
            if (restoredId != null || notificationId != null) {
                draft = store.get(restoredId != null ? restoredId : notificationId);
            } else {
                CaptureDraftStore.Draft active = store.get(MemoRecorderService.activeId());
                if (active != null && CaptureDraftStore.sameDestination(active.dest, destination, true)) draft = active;
                if (draft == null) draft = store.latest(destination, CaptureDraftStore.Kind.OPUS);
            }
        } catch (IOException e) {
            say("Could not open the draft");
        }
        if (draft != null) {
            destination = draft.dest;
            destinationLabel = draft.label;
        }
        setTitle(destinationLabel);
        build();
        if (draft == null && intent.getBooleanExtra(EXTRA_SHOW, false)) {
            finish();
            return;
        }
        if (draft == null && autoStart && MemoRecorderService.activeId() == null) beginOnResume = true;
        if (resumed) refresh();
    }

    @Override protected void onResume() {
        super.onResume();
        if (isFinishing()) return;
        if (deferredState != null) {
            awaitRestore();
            return;
        }
        if (closeIfOwnerChanged()) return;
        onResumeReady();
    }

    /** A recreated recorder waits for its account; when it runs out the draft is held, with Try again (audit). */
    private void awaitRestore() {
        if (checkingLine != null && checkingLine.getParent() == null) setContentView(checkingLine);
        bindingWait.await(this, owner, () -> {
            Bundle restored = deferredState;
            deferredState = null;
            begin(restored == null || restored.isEmpty() ? null : restored);
            if (!isFinishing()) onResumeReady();
        }, () -> bindingWait.hold(this, "Your recording", this::awaitRestore), checkingLine);
    }

    private void onResumeReady() {
        resumed = true;
        if (beginOnResume) {
            beginOnResume = false;
            if (!asking) start();
        }
        refresh();
    }

    @Override protected void onPause() {
        bindingWait.cancel();
        resumed = false;
        if (!asking) pauseCapture();
        stopPlayback();
        main.removeCallbacks(watch);
        super.onPause();
    }

    @Override protected void onStop() {
        // Home and lock finalize capture even if a permission interstitial is visible.
        pauseCapture();
        if (!isChangingConfigurations()) {
            waitingForMic = false;
            beginOnResume = false;
        }
        super.onStop();
    }

    private void pauseCapture() {
        if (completed || draft == null || sending || (!requested && !active())) return;
        MemoRecorderService.withdrawStart(draft.id);
        try { service(MemoRecorderService.ACTION_PAUSE, false); }
        catch (RuntimeException unavailable) {
            if (active()) stopService(new Intent(this, MemoRecorderService.class));
        }
    }

    private boolean active() {
        return draft != null && draft.id.equals(MemoRecorderService.activeId())
                && MemoRecorderService.startedAtMs() > 0;
    }

    private void service(String action, boolean foreground) { service(action, foreground, draft.id); }

    private void service(String action, boolean foreground, String id) {
        Intent intent = new Intent(this, MemoRecorderService.class).setAction(action)
                .putExtra(MemoRecorderService.EXTRA_DRAFT, id)
                .putExtra(CaptureScope.EXTRA, owner);
        if (foreground) startForegroundService(intent);
        else startService(intent);
    }

    private void start() {
        if (completed || asking || active() || requested || isFinishing() || closeIfOwnerChanged()) return;
        if (getSystemService(KeyguardManager.class).isKeyguardLocked()) return;
        if (MemoRecorderService.activeId() != null) {
            say("Another memo is being finalized. Try again in a moment.");
            return;
        }
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        boolean notifications = Build.VERSION.SDK_INT < 33
                || checkSelfPermission(PermissionAsk.NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String[] permissions = PermissionAsk.toRequest(Build.VERSION.SDK_INT, mic, notifications,
                prefs.getBoolean(ASKED_NOTIFICATIONS, false));
        if (permissions.length == 0) {
            if (!notifications) hint.setText(NOTIFICATIONS_OFF);
            if (mic) begin();
            return;
        }

        // Wait until the foreground permission interaction is complete before using the mic.
        if (PermissionAsk.asksForNotifications(permissions)) {
            prefs.edit().putBoolean(ASKED_NOTIFICATIONS, true).apply();
        }
        waitingForMic = true;
        asking = true;
        status.setText("Waiting for permission…");
        resume.setEnabled(false);
        requestPermissions(permissions, REQUEST_PERMISSIONS);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQUEST_PERMISSIONS) return;
        boolean waiting = waitingForMic && !completed && !isFinishing() && !isDestroyed();
        waitingForMic = asking = false;
        if (!waiting) {
            refresh();
            return;
        }
        boolean granted = PermissionAsk.micGranted(permissions, grantResults,
                checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
        if (RecorderMachine.canBeginAfterPermission(waiting, granted)) {
            if (resumed) start();
            else beginOnResume = true;
        } else {
            say("No microphone permission. Nothing was recorded.");
            refresh();
        }
    }

    private void begin() {
        if (!resumed || !hasWindowFocus()) {
            beginOnResume = true;
            return;
        }
        try {
            if (draft == null) {
                CaptureDraftStore.Kind kind = RecorderMachine.format(Build.VERSION.SDK_INT) == RecorderMachine.Format.OGG_OPUS
                        ? CaptureDraftStore.Kind.OPUS : CaptureDraftStore.Kind.AAC;
                draft = store.create(destination, destinationLabel, kind);
            }
            requested = true;
            MemoRecorderService.allowStart(draft.id);
            service(MemoRecorderService.ACTION_START, true);
            refresh();
            String requestedId = draft.id;
            main.postDelayed(() -> {
                if (draft != null && draft.id.equals(requestedId) && requested && !active()) {
                    requested = false;
                    refresh();
                }
            }, 3500);
        } catch (IOException | RuntimeException refused) {
            if (draft != null) MemoRecorderService.withdrawStart(draft.id);
            requested = false;
            refresh();
            say("Could not start recording");
        }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (RecorderMachine.shouldPauseForWindowFocus(hasFocus, requested || active())) {
            pauseCapture();
        }
        if (!hasFocus || !resumed || !beginOnResume || asking) return;
        beginOnResume = false;
        start();
    }

    private void refresh() {
        main.removeCallbacks(watch);
        if (completed || isFinishing() || closeIfOwnerChanged()) return;
        if (active()) {
            if (!seenRecording) {
                long elapsed = System.currentTimeMillis() - MemoRecorderService.startedAtMs();
                clock.setBase(SystemClock.elapsedRealtime() - Math.max(0, elapsed));
                clock.start();
            }
            if (!seenRecording) {
                // A buzz says it is listening; the level bars start moving.
                stop.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS);
                main.removeCallbacks(meter);
                main.post(meter);
            }
            seenRecording = true;
            status.setText(sending ? "Sending…" : "Tap to send");
            stop.setMode(RecordButton.Mode.SEND, !sending);
            stop.setEnabled(!sending);
            resume.setVisibility(android.view.View.GONE);
            discard.setVisibility(android.view.View.GONE);
            main.postDelayed(watch, 200);
            return;
        }
        if (seenRecording) {
            requested = seenRecording = false;
            clock.stop();
            main.removeCallbacks(meter);
        }
        if (wave != null) wave.clear();
        if (draft != null && sending) {
            try {
                if (store.get(draft.id) == null) {
                    if (!holdingOutcome) {
                        holdingOutcome = true;
                        completed = true;
                        CaptureUi.saved(this, draft.id, owner, this::finish);
                    }
                    return;
                }
            } catch (IOException e) {
                say("Could not check the draft");
            }
            sending = false;
        }
        boolean ready = draft != null && draft.hasContent();
        boolean interrupted = draft != null && draft.interruption().isFile();
        status.setText(ready ? "Draft saved. Tap to send"
                : interrupted ? "Recording interrupted. The audio could not be played."
                : requested ? "Starting…" : asking ? "Waiting for permission…" : "Tap to record");
        stop.setMode(ready ? RecordButton.Mode.SEND : RecordButton.Mode.RECORD, false);
        stop.setEnabled(ready || (!asking && !requested && !interrupted));
        resume.setVisibility(ready ? android.view.View.VISIBLE : android.view.View.GONE);
        resume.setEnabled(ready && !asking && !requested);
        discard.setVisibility(ready ? android.view.View.VISIBLE : android.view.View.GONE);
        discard.setEnabled(!sending);
        if (requested && resumed) main.postDelayed(watch, 200);
    }

    private void review() {
        if (closeIfOwnerChanged()) return;
        if (draft == null || !draft.hasContent()) {
            start();
            return;
        }
        stopPlayback();
        try {
            player = new MediaPlayer();
            player.setDataSource(draft.file.getPath());
            player.setOnPreparedListener(MediaPlayer::start);
            player.setOnCompletionListener(ignored -> stopPlayback());
            player.setOnErrorListener((ignored, what, extra) -> {
                stopPlayback();
                say("Could not play this recording");
                return true;
            });
            player.prepareAsync();
            status.setText("Playing saved recording");
        } catch (IOException | RuntimeException failure) {
            stopPlayback();
            say("Could not play this recording");
        }
    }

    private void stopPlayback() {
        if (player == null) return;
        player.release();
        player = null;
    }

    private void send() {
        if (draft == null || sending || completed || closeIfOwnerChanged()) return;
        sending = true;
        stopPlayback();
        try {
            if (active()) {
                service(MemoRecorderService.ACTION_SEND, false);
                refresh();
                return;
            }
            if (store.sendForCurrentOwner(draft.id)) {
                CaptureFiles.tellPayload(this);
                completed = true;
                holdingOutcome = true;
                CaptureUi.saved(this, draft.id, owner, this::finish);
                sending = false;
                return;
            }
        } catch (IOException | RuntimeException failure) {
            say("Could not queue memo. Check the draft and try again.");
        }
        sending = false;
        refresh();
    }

    private void discardDraft(String id, boolean confirmed) {
        try {
            if (id != null && confirmed && (active() || requested)) {
                service(MemoRecorderService.ACTION_DISCARD, false, id);
            } else if (id != null && !store.discard(id, confirmed)) {
                refresh();
                return;
            }
            completed = true;
            waitingForMic = beginOnResume = asking = false;
            finish();
        } catch (IOException | RuntimeException failure) {
            say("Could not discard the draft");
        }
    }

    void confirmDiscard() {
        if (completed || sending || closeIfOwnerChanged()) return;
        if (draft == null || !(requested || active() || draft.requiresDiscardConfirmation())) {
            discardDraft(draft == null ? null : draft.id, false);
            return;
        }
        invalidateDiscard();
        DraftDiscard.Request selected = confirmation.ask(draft.id);
        pauseCapture();
        discardDialog = new AlertDialog.Builder(this, DaylightTheme.alert())
                .setTitle("Discard this recording?")
                .setMessage("The audio will be lost.")
                .setNegativeButton("Keep draft", null)
                .setPositiveButton("Discard draft", (dialog, which) -> {
                    if (!closeIfOwnerChanged() && confirmation.confirm(selected, draft == null ? null : draft.id)) {
                        discardDraft(selected.id, true);
                    }
                }).show();
    }

    private void invalidateDiscard() {
        confirmation.invalidate();
        if (discardDialog != null) {
            discardDialog.dismiss();
            discardDialog = null;
        }
    }

    private boolean closeIfOwnerChanged() {
        if (CaptureScope.currentIs(owner)) return false;
        invalidateDiscard();
        pauseCapture();
        stopPlayback();
        finish();
        return true;
    }

    /**
     * Back leaves and keeps the recording as a draft: it is already saved, so asking "discard?"
     * protected nothing. A recording with nothing in it is just dropped. Throwing audio away is the
     * explicit "Discard draft" button, which still asks.
     */
    @Override public void onBackPressed() {
        if (completed || sending || closeIfOwnerChanged()) { super.onBackPressed(); return; }
        if (draft == null || !(requested || active() || draft.requiresDiscardConfirmation())) {
            discardDraft(draft == null ? null : draft.id, false);
            return;
        }
        invalidateDiscard();
        pauseCapture();
        stopPlayback();
        say("Recording kept as a draft");
        finish();
    }

    private void say(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_LONG).show();
    }

    private void build() {
        // The theme follows dark mode (and a device's theme.mode) by itself.
        t = DaylightTheme.of(this);
        int ink = t.ink;
        int secondary = t.inkMuted;
        int control = t.surfaceVariant;
        int accent = t.primary;
        int side = dp(WindowClass.of(this).marginDp());

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER_HORIZONTAL);
        layout.setPadding(side, dp(Space.L), side, dp(Space.XL));

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = t.text(this, destinationLabel, Type.HEADLINE, ink, true);
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        header.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        ImageButton close = new ImageButton(this);
        close.setImageResource(R.drawable.ic_memo_close);
        close.setImageTintList(ColorStateList.valueOf(ink));
        close.setBackground(t.pressable(DaylightTheme.round(control, dp(Buttons.TEXT_DP / 2))));
        close.setContentDescription("Close recorder, keeping the draft");
        close.setOnClickListener(v -> onBackPressed());
        header.addView(close, new LinearLayout.LayoutParams(dp(Buttons.TEXT_DP), dp(Buttons.TEXT_DP)));
        layout.addView(header, new LinearLayout.LayoutParams(-1, -2));

        // The point of the screen: how long, how loud, and one button.
        clock = new Chronometer(this);
        t.style(clock, Type.NUMERAL, ink, false);
        clock.setFontFeatureSettings("tnum");
        clock.setGravity(Gravity.CENTER);
        clock.setPadding(0, dp(Space.L), 0, 0);
        layout.addView(clock);

        wave = new WaveView(this, accent);
        layout.addView(wave, new LinearLayout.LayoutParams(-1, dp(72)));

        stop = new RecordButton(this, accent);
        stop.setEnabled(false);
        stop.setOnClickListener(v -> primary());
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-2, -2);
        buttonParams.topMargin = dp(Space.S);
        layout.addView(stop, buttonParams);

        status = t.text(this, "Preparing recorder…", Type.BODY, secondary, false);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, dp(Space.S), 0, 0);
        layout.addView(status);

        hint = t.text(this, "", Type.LABEL, secondary, false);
        hint.setGravity(Gravity.CENTER);
        layout.addView(hint);

        // Only with a saved draft, and small: listening back, and throwing it away.
        LinearLayout links = new LinearLayout(this);
        links.setGravity(Gravity.CENTER);
        links.setPadding(0, dp(Space.S), 0, 0);
        resume = CaptureUi.link(this, "Listen first");
        resume.setTextColor(accent);
        resume.setOnClickListener(v -> review());
        links.addView(resume);
        discard = CaptureUi.link(this, "Discard draft");
        discard.setTextColor(secondary);
        discard.setOnClickListener(v -> confirmDiscard());
        links.addView(discard);
        layout.addView(links, new LinearLayout.LayoutParams(-1, -2));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(layout);
        setContentView(scroll);
        present();
    }

    /**
     * The recorder's window in its window class's form (shell-kit AdaptiveSheet): a bottom
     * sheet on a phone and a MEDIUM window, a centred dialog wider. On the surface color.
     */
    private void present() {
        AdaptiveSheet.presentActivity(this, DaylightTheme.of(this).surface, false);
    }

    /** The big button: send what is being recorded or saved, or start a recording. */
    private void primary() {
        if (active() || (draft != null && draft.hasContent())) send(); else start();
    }


    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        invalidateDiscard();
        if (receiverRegistered) unregisterReceiver(screenOff);
        main.removeCallbacksAndMessages(null);
        stopPlayback();
        super.onDestroy();
    }
}
