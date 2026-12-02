package net.kckern.daylight.cap.mediaservice.shell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionToken;

import com.google.common.util.concurrent.ListenableFuture;

import net.kckern.daylight.shellkit.NowPlayingNote;
import net.kckern.daylight.shellkit.ShellStart;
import net.kckern.daylight.shellkit.SpeakerWidgetState;
import net.kckern.daylight.shellkit.SpeakerWidgetState.Phase;
import net.kckern.daylight.shellkit.UiTelemetry;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A playlist widget aimed at a hub speaker, tapped: starts the list on the speaker with no
 * window. The widget's immutable PendingIntent.getForegroundService reaches it (a widget tap
 * may start a foreground service from the background); it calls startForeground at once with
 * a short "Starting … on …" notice and keeps it only while the start is under way.
 *
 * <p>The steps are Now playing's for the same tap (SpeakerStart): the speaker must still be in
 * the household's list (else the card says it is not available and nothing plays); its session
 * is read (SpeakerBusy) and a busy or unreadable speaker gets nothing sent, the card saying so,
 * and a second tap on that card plays anyway; a free one gets {@code screen-command load
 * queue}, and a refusal is the backend's own sentence on the card. Once accepted, the phone's
 * remote (RemoteControlService) is pointed at the speaker, the same TARGET Now playing sends,
 * so its notification (pause, next, volume) appears when the speaker plays. The card says
 * "Starting…" until the speaker reports playing, or SpeakerWidgetState.START_MS passes.
 *
 * <p>Not exported: only this app's own widget PendingIntents reach it.
 */
public class SpeakerStartService extends Service {
    private static final String TAG = "Daylight-Widget";
    private static final String CHANNEL = "daylight_play_start";
    private static final int NOTICE_ID = 0x0da8;
    /** After "playing": how long the starting notice is kept while the remote's notification comes up. */
    private static final long HANDOFF_MS = 3_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExecutorService io;
    private PayloadMedia media;
    /** The starts under way, by widget id (main thread). */
    private final Map<Integer, Job> jobs = new HashMap<>();
    private int lastStartId;

    /** One tap's start. */
    private final class Job {
        final int widget;
        final String device, name, list, title, art;
        final boolean shuffle, anyway;
        final long tappedAt = SystemClock.elapsedRealtime();
        boolean sent, done;
        ListenableFuture<MediaController> remote;
        MediaController controller;

        Job(int widget, String device, String name, String list, String title, String art, boolean shuffle, boolean anyway) {
            this.widget = widget;
            this.device = device;
            this.name = name;
            this.list = list;
            this.title = title;
            this.art = art;
            this.shuffle = shuffle;
            this.anyway = anyway;
        }

        long elapsed() { return SystemClock.elapsedRealtime() - tappedAt; }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        io = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "Daylight-speaker-start");
            t.setDaemon(true);
            return t;
        });
        media = new PayloadMedia();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        lastStartId = startId;
        String title = intent == null ? "" : nz(intent.getStringExtra(SpeakerStart.EXTRA_TITLE));
        String name = intent == null ? "" : nz(intent.getStringExtra(SpeakerStart.EXTRA_NAME));
        // First, before anything can fail: Android stops a foreground start that never calls startForeground.
        try {
            enterForeground(title, name);
        } catch (RuntimeException refused) {
            Log.w(TAG, "speaker widget: could not enter the foreground: " + refused.getClass().getSimpleName());
            stopIfIdle();
            return START_NOT_STICKY;
        }
        int widget = intent == null ? -1 : intent.getIntExtra(SpeakerStart.EXTRA_WIDGET, -1);
        String device = intent == null ? null : intent.getStringExtra(SpeakerStart.EXTRA_DEVICE);
        String list = SpeakerStart.listId(intent == null ? null : intent.getStringExtra(SpeakerStart.EXTRA_LIST));
        if (widget < 0 || !SpeakerStart.validDevice(device) || list == null) {
            Log.w(TAG, "speaker widget: tap without a widget, a speaker or a list");
            stopIfIdle();
            return START_NOT_STICKY;
        }
        if (name.isEmpty()) name = device;
        SpeakerWidgetState now = SpeakerWidgetState.get(this, widget);
        Phase shown = SpeakerWidgetState.shown(now.phase, now.at, System.currentTimeMillis());
        if (jobs.containsKey(widget) && SpeakerWidgetState.repeatTap(shown)) {
            Log.i(TAG, "speaker widget " + widget + ": repeat tap while starting, dropped");
            event("widget.speaker.tap", "repeat", true);
            return START_NOT_STICKY;
        }
        boolean anyway = SpeakerWidgetState.tapPlaysAnyway(shown);
        Job job = new Job(widget, device, name, list, title, nz(intent.getStringExtra(SpeakerStart.EXTRA_ART)),
                intent.getBooleanExtra(SpeakerStart.EXTRA_SHUFFLE, false), anyway);
        Job before = jobs.put(widget, job);
        if (before != null) { before.done = true; release(before); }
        Log.i(TAG, "speaker widget " + widget + ": tap" + (anyway ? ", plays anyway" : ""));
        event("widget.speaker.tap", "anyway", anyway);
        SpeakerWidgetState.set(this, widget, Phase.STARTING, device, "");
        ShellStart.ensure(this);
        io.execute(() -> check(job));
        main.postDelayed(() -> timeout(job), SpeakerWidgetState.START_MS);
        return START_NOT_STICKY;
    }

    /** Off the main thread: still listed, then free (unless the person said play anyway), then the load. */
    private void check(Job job) {
        if (gone(job.device)) {
            main.post(() -> settle(job, Phase.GONE, "", "gone"));
            return;
        }
        if (!job.anyway) {
            ScreenSnapshot snap = null;
            try {
                snap = ScreenSnapshot.parse(new JSONObject(media.screenSession(job.device, SpeakerBusy.READ_MS)));
            } catch (Exception unread) {
                Log.w(TAG, "speaker widget " + job.widget + ": session read failed: " + unread.getClass().getSimpleName());
            }
            SpeakerBusy.Decision decision = SpeakerBusy.decide(snap);
            Log.i(TAG, "speaker widget " + job.widget + ": " + decision);
            if (decision != SpeakerBusy.Decision.SEND) {
                Phase phase = SpeakerStart.phaseFor(decision);
                String said = decision == SpeakerBusy.Decision.UNREACHABLE ? "Can't reach home" : "";
                String why = decision == SpeakerBusy.Decision.OFFER_BUSY ? "busy"
                        : decision == SpeakerBusy.Decision.UNREACHABLE ? "unreachable" : "unchecked";
                main.post(() -> settle(job, phase, said, why));
                return;
            }
        }
        main.post(() -> send(job));
    }

    /**
     * Whether the speaker has left the household's list: the phone home's cached list first;
     * when that lacks it, the payload's list (which also refreshes the cache). Not known (no
     * list, home not answering) is not gone: the start goes on and says what home says.
     */
    private boolean gone(String device) {
        SharedPreferences home = getSharedPreferences("daylight.home", MODE_PRIVATE);
        String cached = home.getString("screens", "");
        if (Boolean.TRUE.equals(SpeakerStart.listed(cached, device))) return false;
        String fresh = null;
        try {
            fresh = SpeakerStart.items(media.screens(SpeakerStart.LIST_MS));
        } catch (Exception unanswered) {
            Log.i(TAG, "speaker widget: the household list did not answer: " + unanswered.getClass().getSimpleName());
        }
        if (fresh != null && !fresh.equals(cached) && !"[]".equals(fresh)) home.edit().putString("screens", fresh).apply();
        return Boolean.FALSE.equals(SpeakerStart.listed(fresh, device));
    }

    /** Main thread: the load, sent once. */
    private void send(Job job) {
        if (job.done || jobs.get(job.widget) != job) return;
        job.sent = true;
        NowPlayingNote.starting(job.device, job.name, job.title, "", job.art, SystemClock.elapsedRealtime(), "c:" + job.list);
        Log.i(TAG, "speaker widget " + job.widget + ": start sent");
        event("widget.speaker.start-sent", "anyway", job.anyway);
        io.execute(() -> {
            JSONObject reply = null;
            try {
                JSONObject request = new JSONObject().put("op", "screen-command").put("device", job.device)
                        .put("command", "load").put("queue", job.list);
                if (job.shuffle) request.put("shuffle", true);
                reply = new JSONObject(media.screenCommand(request, PlayBudget.SCREEN_MS));
            } catch (Exception failed) {
                Log.w(TAG, "speaker widget " + job.widget + ": load failed: " + failed.getClass().getSimpleName());
            }
            String said = SpeakerStart.refusal(reply, job.name);
            if (!said.isEmpty()) {
                if (reply != null) Log.w(TAG, "speaker widget " + job.widget + ": load refused " + reply.optInt("status")
                        + " " + reply.optString("code"));
                main.post(() -> {
                    NowPlayingNote.abandonStart(job.device, "c:" + job.list);
                    settle(job, Phase.REFUSED, said, "refused");
                });
                return;
            }
            Log.i(TAG, "speaker widget " + job.widget + ": load accepted");
            main.post(() -> attachRemote(job));
            poll(job);
        });
    }

    /** Off the main thread: reads the speaker until it reports playing or the start runs out of time. */
    private void poll(Job job) {
        while (!job.done) {
            ScreenSnapshot snap = null;
            try {
                snap = ScreenSnapshot.parse(new JSONObject(media.screenSession(job.device, SpeakerBusy.READ_MS)));
            } catch (Exception unread) {
                // Read again on the next round; the clock decides.
            }
            Phase phase = SpeakerStart.afterSend(SpeakerStart.playing(snap), job.elapsed());
            if (phase != Phase.STARTING) {
                main.post(() -> settle(job, phase, "", phase == Phase.PLAYING ? "playing" : "timeout"));
                return;
            }
            try {
                Thread.sleep(SpeakerStart.POLL_MS);
            } catch (InterruptedException stop) {
                return;
            }
        }
    }

    /**
     * The phone's remote on this speaker, as Now playing points it (TARGET, then WATCH so it
     * reads every second while this start waits): its notification follows the speaker.
     */
    private void attachRemote(Job job) {
        if (job.done) return;
        try {
            SessionToken token = new SessionToken(this, new ComponentName(this, RemoteControlService.class));
            ListenableFuture<MediaController> f = new MediaController.Builder(this, token).buildAsync();
            job.remote = f;
            f.addListener(() -> {
                try {
                    MediaController c = f.get();
                    if (job.remote != f) { c.release(); return; }
                    job.controller = c;
                    Bundle target = new Bundle();
                    target.putString(RemoteControlService.EXTRA_DEVICE, job.device);
                    target.putString(RemoteControlService.EXTRA_NAME, job.name);
                    c.sendCustomCommand(new SessionCommand(RemoteControlService.TARGET, Bundle.EMPTY), target);
                    watch(c, !job.done);
                    if (job.done) release(job);
                    Log.i(TAG, "speaker widget " + job.widget + ": remote on the speaker");
                } catch (Exception e) {
                    Log.w(TAG, "speaker widget " + job.widget + ": no remote: " + e.getClass().getSimpleName());
                }
            }, main::post);
        } catch (RuntimeException e) {
            Log.w(TAG, "speaker widget " + job.widget + ": could not reach the remote: " + e.getClass().getSimpleName());
        }
    }

    private static void watch(MediaController c, boolean on) {
        Bundle args = new Bundle();
        args.putBoolean(RemoteControlService.EXTRA_ON, on);
        c.sendCustomCommand(new SessionCommand(RemoteControlService.WATCH, Bundle.EMPTY), args);
    }

    /** Main thread: the start ran out of time before it settled. */
    private void timeout(Job job) {
        if (job.done || jobs.get(job.widget) != job) return;
        if (job.sent) NowPlayingNote.abandonStart(job.device, "c:" + job.list);
        settle(job, Phase.TIMEOUT, "", "timeout");
    }

    /** Main thread: the start is over; the card says how, and the service goes when nothing else is under way. */
    private void settle(Job job, Phase phase, String sentence, String event) {
        if (job.done || jobs.get(job.widget) != job) return;
        job.done = true;
        jobs.remove(job.widget);
        SpeakerWidgetState.set(this, job.widget, phase, job.device, sentence);
        Log.i(TAG, "speaker widget " + job.widget + ": " + event + " after " + job.elapsed() / 1000 + " s");
        switch (event) {
            case "playing": event("widget.speaker.playing", "ms", job.elapsed()); break;
            case "timeout": event("widget.speaker.timeout", "sent", job.sent); break;
            case "busy": case "unchecked": event("widget.speaker.busy", "why", event); break;
            case "gone": event("widget.speaker.gone", "sent", false); break;
            default: event("widget.speaker.refused", "reason", reasonOf(event, sentence));
        }
        release(job);
        // The card settles on its own words' clock: one more draw then (a redraw only; it reads the time).
        long settleIn = SpeakerWidgetState.nextChangeIn(phase, System.currentTimeMillis(), System.currentTimeMillis());
        if (settleIn > 0) {
            main.postDelayed(() -> {
                net.kckern.daylight.shellkit.PlaylistWidgetState.redraw(this);
                stopIfIdle();
            }, settleIn + 200);
        }
        // Playing: the notice stays a moment longer, so the remote's own notification (it reads the
        // speaker every second while this start watched) takes over while this app is still in the foreground.
        main.postDelayed(() -> {
            stopForegroundIfIdle();
            if (settleIn <= 0) stopIfIdle();
        }, phase == Phase.PLAYING ? HANDOFF_MS : 0);
    }

    /** "unreachable" or "refused": a word for the log, never the backend's sentence. */
    private static String reasonOf(String event, String sentence) {
        return "unreachable".equals(event) ? "unreachable" : sentence == null || sentence.isEmpty() ? "unknown" : "said";
    }

    private void release(Job job) {
        MediaController c = job.controller;
        job.controller = null;
        if (c != null) {
            if (c.isConnected()) watch(c, false);
            c.release();
        } else if (job.remote != null) {
            MediaController.releaseFuture(job.remote);
        }
        job.remote = null;
    }

    private void enterForeground(String title, String speaker) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Starting playback", NotificationManager.IMPORTANCE_LOW));
        }
        String what = title == null || title.trim().isEmpty() ? "playlist" : title.trim();
        String where = speaker == null || speaker.trim().isEmpty() ? "" : " on " + speaker.trim();
        Notification notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle("Starting " + what + where + "…")
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTICE_ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTICE_ID, notice);
    }

    private void stopForegroundIfIdle() {
        if (jobs.isEmpty()) stopForeground(STOP_FOREGROUND_REMOVE);
    }

    private void stopIfIdle() {
        if (!jobs.isEmpty()) return;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelfResult(lastStartId);
    }

    private void event(String name, String key, Object value) {
        try {
            UiTelemetry.event(this, "Widget", name, new JSONObject().put(key, value).put("target", "speaker"));
        } catch (Exception ignored) {
            // Telemetry never stops a start.
        }
    }

    @Override public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        for (Job job : jobs.values()) {
            job.done = true;
            release(job);
            if (!job.sent) SpeakerWidgetState.set(this, job.widget, Phase.READY, job.device, "");
        }
        jobs.clear();
        if (io != null) io.shutdownNow();
        super.onDestroy();
    }

    private static String nz(String s) { return s == null ? "" : s; }
}
