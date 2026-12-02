package net.kckern.daylight.cap.mediaservice.shell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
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
 * a short "Starting … on …" notice.
 *
 * <p>The steps are Now playing's for the same tap (SpeakerStart): the speaker must still be in
 * the household's list (else the card says it is gone and nothing plays); its session is read
 * (SpeakerBusy) and a busy or unreadable speaker gets nothing sent, the card saying so, and a
 * second tap on that card plays anyway; a card that already says this list plays keeps saying
 * so when the speaker is busy, with nothing restarted; a free speaker gets {@code
 * screen-command load queue}, and a refusal shows on the card (its sentence in the content
 * description and the log). Once accepted, the phone's remote (RemoteControlService) is pointed
 * at the speaker, the same TARGET Now playing sends. The card says "Starting…" until the
 * speaker reports playing, or SpeakerWidgetState.START_MS passes.
 *
 * <p>The hand-off. After "playing" the notice stays in the foreground until the remote holds
 * the foreground itself (its pause, next and volume notification is up), so the remote's own
 * foreground start happens while this app is still in the foreground. If Android refuses it
 * anyway, or it does not come within SpeakerStart.HANDOFF_MS, that is logged
 * ({@code widget.speaker.remote-handoff-failed}) and this notice stands in: "Playing … on …",
 * tap for Now playing on the speaker, a Pause button (Play while paused; none until the
 * remote is connected), the remote kept bound (alive) behind it, until the remote takes
 * over, the speaker stops, stays paused ten minutes, or three reads in a row get no answer
 * (SpeakerStart.StandIn). A new hold replaces an old one without dropping the notice or the
 * service; the service stops only when no start and no hold remain.
 *
 * <p>Not exported: only this app's own widget PendingIntents and its own notice reach it.
 */
public class SpeakerStartService extends Service {
    private static final String TAG = "Daylight-Widget";
    private static final String CHANNEL = "daylight_play_start";
    private static final int NOTICE_ID = 0x0da8;
    /** The stand-in notice's Pause and Play buttons. */
    private static final String ACTION_PAUSE = "net.kckern.daylight.action.SPEAKER_STANDIN_PAUSE";
    private static final String ACTION_PLAY = "net.kckern.daylight.action.SPEAKER_STANDIN_PLAY";

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExecutorService io;
    private PayloadMedia media;
    /** The starts under way, by widget id (main thread). */
    private final Map<Integer, Job> jobs = new HashMap<>();
    /** The notice waiting for, or standing in for, the remote's notification; null when none (main thread). */
    private Hold hold;
    private int lastStartId;

    /** One tap's start. */
    private final class Job {
        final int widget;
        final String device, name, list, title, art;
        final boolean shuffle, anyway, cardSaidPlaying;
        final long tappedAt = SystemClock.elapsedRealtime();
        volatile boolean sent, done;
        ListenableFuture<MediaController> remote;
        MediaController controller;

        Job(int widget, String device, String name, String list, String title, String art, boolean shuffle, boolean anyway,
            boolean cardSaidPlaying) {
            this.widget = widget;
            this.device = device;
            this.name = name;
            this.list = list;
            this.title = title;
            this.art = art;
            this.shuffle = shuffle;
            this.anyway = anyway;
            this.cardSaidPlaying = cardSaidPlaying;
        }

        long elapsed() { return SystemClock.elapsedRealtime() - tappedAt; }
    }

    /** The remote's hand-off after "playing" (see the class note). */
    private final class Hold {
        final String device, name, title;
        final long since = SystemClock.elapsedRealtime();
        ListenableFuture<MediaController> remote;
        MediaController controller;
        boolean standingIn;
        final SpeakerStart.StandIn reads = new SpeakerStart.StandIn();
        volatile boolean over;

        Hold(String device, String name, String title) {
            this.device = device;
            this.name = name;
            this.title = title;
        }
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
        if (intent != null && (ACTION_PAUSE.equals(intent.getAction()) || ACTION_PLAY.equals(intent.getAction()))) {
            // The stand-in notice's button: the speaker is paused or played through the remote, as its own notification would.
            boolean pause = ACTION_PAUSE.equals(intent.getAction());
            Hold h = hold;
            if (h != null && h.controller != null && h.controller.isConnected()) {
                if (pause) h.controller.pause(); else h.controller.play();
                h.reads.paused = pause;
                restoreNotice();
                Log.i(TAG, "speaker widget: " + (pause ? "paused" : "played") + " from the stand-in notice");
            }
            return START_NOT_STICKY;
        }
        String title = intent == null ? "" : nz(intent.getStringExtra(SpeakerStart.EXTRA_TITLE));
        String name = intent == null ? "" : nz(intent.getStringExtra(SpeakerStart.EXTRA_NAME));
        // First, before anything can fail: Android stops a foreground start that never calls startForeground.
        try {
            enterForeground(starting(title, name), null);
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
            restoreNotice();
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
        boolean saidPlaying = shown == Phase.PLAYING && device.equals(now.device);
        Job job = new Job(widget, device, name, list, title, nz(intent.getStringExtra(SpeakerStart.EXTRA_ART)),
                intent.getBooleanExtra(SpeakerStart.EXTRA_SHUFFLE, false), anyway, saidPlaying);
        Job before = jobs.put(widget, job);
        if (before != null) { before.done = true; release(before); }
        Log.i(TAG, "speaker widget " + widget + ": tap" + (anyway ? ", plays anyway" : saidPlaying ? ", card says playing" : ""));
        event("widget.speaker.tap", "anyway", anyway);
        // A card that says this list plays keeps saying so while the speaker is checked.
        if (!saidPlaying) SpeakerWidgetState.set(this, widget, Phase.STARTING, device, "");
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
            if (SpeakerStart.alreadyPlayingOwn(job.cardSaidPlaying, decision)) {
                main.post(() -> settle(job, Phase.PLAYING, "", "already"));
                return;
            }
            if (decision != SpeakerBusy.Decision.SEND) {
                Phase phase = SpeakerStart.phaseFor(decision);
                String said = decision == SpeakerBusy.Decision.UNREACHABLE ? SpeakerWidgetState.UNREACHABLE : "";
                String why = decision == SpeakerBusy.Decision.OFFER_BUSY ? "busy"
                        : decision == SpeakerBusy.Decision.UNREACHABLE ? "unreachable" : "unchecked";
                main.post(() -> settle(job, phase, said, why));
                return;
            }
        }
        main.post(() -> send(job));
    }

    /**
     * Whether the speaker has left the household's list (SpeakerStart.gone): the payload's list
     * first when it answers within SpeakerStart.LIST_MS (it also refreshes the cache), else the
     * phone home's cached list.
     */
    private boolean gone(String device) {
        SharedPreferences home = getSharedPreferences("daylight.home", MODE_PRIVATE);
        String cached = home.getString("screens", "");
        String fresh = null;
        try {
            fresh = SpeakerStart.items(media.screens(SpeakerStart.LIST_MS));
        } catch (Exception unanswered) {
            Log.i(TAG, "speaker widget: the household list did not answer, the cached one is used: "
                    + unanswered.getClass().getSimpleName());
        }
        if (fresh != null && !fresh.equals(cached) && !"[]".equals(fresh)) home.edit().putString("screens", fresh).apply();
        return SpeakerStart.gone(fresh, cached, device);
    }

    /** Main thread: the load, sent once. */
    private void send(Job job) {
        if (job.done || jobs.get(job.widget) != job) return;
        job.sent = true;
        if (job.cardSaidPlaying) SpeakerWidgetState.set(this, job.widget, Phase.STARTING, job.device, "");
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
                // The server's sentence goes to the log and the card's content description, never on the card.
                Log.w(TAG, "speaker widget " + job.widget + ": load refused"
                        + (reply == null ? "" : " " + reply.optInt("status") + " " + reply.optString("code")) + ": " + said);
                String why = reply == null ? "unreachable" : "refused";
                main.post(() -> {
                    NowPlayingNote.abandonStart(job.device, "c:" + job.list);
                    settle(job, Phase.REFUSED, said, why);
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
        job.remote = connectRemote(job.device, job.name, c -> {
            if (job.done) { watch(c, false); c.release(); return false; }
            job.controller = c;
            Log.i(TAG, "speaker widget " + job.widget + ": remote on the speaker");
            return true;
        });
    }

    /** Connects to the remote, sends TARGET and WATCH on; {@code take} keeps the controller (true) or has released it. */
    private ListenableFuture<MediaController> connectRemote(String device, String name,
                                                             java.util.function.Predicate<MediaController> take) {
        try {
            SessionToken token = new SessionToken(this, new ComponentName(this, RemoteControlService.class));
            ListenableFuture<MediaController> f = new MediaController.Builder(this, token).buildAsync();
            f.addListener(() -> {
                try {
                    MediaController c = f.get();
                    Bundle target = new Bundle();
                    target.putString(RemoteControlService.EXTRA_DEVICE, device);
                    target.putString(RemoteControlService.EXTRA_NAME, name);
                    c.sendCustomCommand(new SessionCommand(RemoteControlService.TARGET, Bundle.EMPTY), target);
                    watch(c, true);
                    take.test(c);
                } catch (Exception e) {
                    Log.w(TAG, "speaker widget: no remote: " + e.getClass().getSimpleName());
                }
            }, main::post);
            return f;
        } catch (RuntimeException e) {
            Log.w(TAG, "speaker widget: could not reach the remote: " + e.getClass().getSimpleName());
            return null;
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
    private void settle(Job job, Phase phase, String sentence, String why) {
        if (job.done || jobs.get(job.widget) != job) return;
        job.done = true;
        jobs.remove(job.widget);
        SpeakerWidgetState.set(this, job.widget, phase, job.device, sentence);
        Log.i(TAG, "speaker widget " + job.widget + ": " + why + " after " + job.elapsed() / 1000 + " s");
        switch (why) {
            case "playing": event("widget.speaker.playing", "ms", job.elapsed()); break;
            case "already": event("widget.speaker.playing", "already", true); break;
            case "timeout": event("widget.speaker.timeout", "sent", job.sent); break;
            case "busy": case "unchecked": event("widget.speaker.busy", "why", why); break;
            case "gone": event("widget.speaker.gone", "sent", false); break;
            default: event("widget.speaker.refused", "reason", "unreachable".equals(why) ? "unreachable" : "said");
        }
        release(job);
        if (phase == Phase.PLAYING) {
            handOff(job.device, job.name, job.title);
            restoreNotice();
            return;
        }
        restoreNotice();
        stopIfIdle();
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

    // ── the hand-off to the remote's notification ───────────────────────────

    /**
     * Main thread: the speaker plays. This notice stays in the foreground until the remote holds
     * it (SpeakerStart.handoff), bound to the remote meanwhile; then it goes.
     */
    private void handOff(String device, String name, String title) {
        // The old hold goes without touching the notice or the service: the new one takes them over.
        if (hold != null) endHold("replaced", false);
        Hold h = new Hold(device, name, title);
        hold = h;
        h.remote = connectRemote(device, name, c -> {
            if (h.over) { watch(c, false); c.release(); return false; }
            h.controller = c;
            // Its button shows once there is a remote to press it through.
            if (h.standingIn) restoreNotice();
            return true;
        });
        main.post(() -> stepHold(h));
    }

    private void stepHold(Hold h) {
        if (h.over || hold != h) return;
        if (!h.standingIn) {
            SpeakerStart.Handoff next = SpeakerStart.handoff(RemoteControlService.inForeground(), RemoteControlService.refusedAt(),
                    h.since, SystemClock.elapsedRealtime());
            switch (next) {
                case DONE:
                    Log.i(TAG, "speaker widget: the remote's notification took over");
                    event("widget.speaker.remote-handoff", "ok", true);
                    endHold("handed over");
                    return;
                case FAILED_REFUSED:
                case FAILED_TIMEOUT: {
                    String why = next == SpeakerStart.Handoff.FAILED_REFUSED ? "refused" : "timeout";
                    Log.w(TAG, "speaker widget: the remote's notification did not take over (" + why
                            + "); this notice stands in while the speaker plays");
                    event("widget.speaker.remote-handoff-failed", "why", why);
                    h.standingIn = true;
                    // The remote reads every few seconds on its own while the speaker plays; no need to keep it at every second.
                    if (h.controller != null && h.controller.isConnected()) watch(h.controller, false);
                    try {
                        if (jobs.isEmpty()) enterForeground(playing(h.title, h.name), h);
                    } catch (RuntimeException refused) {
                        Log.w(TAG, "speaker widget: stand-in notice refused: " + refused.getClass().getSimpleName());
                        endHold("stand-in refused");
                        return;
                    }
                    main.postDelayed(() -> stepHold(h), SpeakerStart.STANDIN_POLL_MS);
                    return;
                }
                default:
                    main.postDelayed(() -> stepHold(h), 500);
                    return;
            }
        }
        // Standing in: the remote may take over later; the speaker stopping ends it.
        if (RemoteControlService.inForeground()) {
            Log.i(TAG, "speaker widget: the remote's notification took over from the stand-in");
            event("widget.speaker.remote-handoff", "ok", "late");
            endHold("handed over late");
            return;
        }
        io.execute(() -> {
            ScreenSnapshot snap = null;
            try {
                snap = ScreenSnapshot.parse(new JSONObject(media.screenSession(h.device, SpeakerBusy.READ_MS)));
            } catch (Exception unread) {
                // Not known: counted as neither.
            }
            ScreenSnapshot read = snap;
            main.post(() -> {
                if (h.over || hold != h) return;
                boolean pausedBefore = h.reads.paused;
                SpeakerStart.StandIn.Step step = h.reads.read(read, SystemClock.elapsedRealtime());
                if (step == SpeakerStart.StandIn.Step.END_PAUSED) {
                    Log.i(TAG, "speaker widget: the speaker stayed paused; the stand-in notice goes");
                    event("widget.speaker.standin-ended", "why", "paused");
                    endHold("left paused");
                    return;
                }
                if (step == SpeakerStart.StandIn.Step.END_STOPPED) {
                    Log.i(TAG, "speaker widget: the speaker stopped; the stand-in notice goes");
                    event("widget.speaker.standin-ended", "why", "stopped");
                    endHold("speaker stopped");
                    return;
                }
                if (step == SpeakerStart.StandIn.Step.END_UNANSWERED) {
                    Log.w(TAG, "speaker widget: no answer about the speaker " + SpeakerStart.STANDIN_UNANSWERED
                            + " times in a row; the stand-in notice goes");
                    event("widget.speaker.standin-ended", "why", "unanswered");
                    endHold("no answer");
                    return;
                }
                if (pausedBefore != h.reads.paused) restoreNotice();
                main.postDelayed(() -> stepHold(h), SpeakerStart.STANDIN_POLL_MS);
            });
        });
    }

    private void endHold(String why) { endHold(why, true); }

    /** @param settle false when a new hold replaces this one: the notice and the service are left to it. */
    private void endHold(String why, boolean settle) {
        Hold h = hold;
        if (h == null) return;
        h.over = true;
        hold = null;
        MediaController c = h.controller;
        h.controller = null;
        if (c != null) {
            if (c.isConnected()) watch(c, false);
            c.release();
        } else if (h.remote != null) {
            MediaController.releaseFuture(h.remote);
        }
        Log.i(TAG, "speaker widget: hand-off over (" + why + ")");
        if (!settle) return;
        restoreNotice();
        stopIfIdle();
    }

    // ── the notice ───────────────────────────────────────────────────────────

    private static String starting(String title, String speaker) {
        return "Starting " + what(title) + where(speaker) + "…";
    }

    private static String playing(String title, String speaker) {
        return "Playing " + what(title) + where(speaker);
    }

    private static String what(String title) { return title == null || title.trim().isEmpty() ? "playlist" : title.trim(); }

    private static String where(String speaker) {
        return speaker == null || speaker.trim().isEmpty() ? "" : " on " + speaker.trim();
    }

    /** The foreground notice: "Starting …", or the stand-in (tap: Now playing on the speaker; Pause). */
    private void enterForeground(String text, Hold standIn) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Starting playback", NotificationManager.IMPORTANCE_LOW));
        }
        Notification.Builder notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(text)
                .setOngoing(true);
        if (standIn != null) {
            // Its own action and data: never the same PendingIntent as the media notifications' (codes 0 and 1).
            Intent open = new Intent("net.kckern.daylight.action.SPEAKER_STANDIN_OPEN",
                    android.net.Uri.parse("daylight-widget://speaker-standin/" + standIn.device))
                    .setClass(this, NowPlayingActivity.class)
                    .putExtra(NowPlayingActivity.EXTRA_TARGET, standIn.device)
                    .putExtra(Starting.EXTRA_TARGET_NAME, standIn.name)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            notice.setContentIntent(PendingIntent.getActivity(this, 2, open,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
            SpeakerStart.Button button = SpeakerStart.button(standIn.controller != null && standIn.controller.isConnected(),
                    standIn.reads.paused);
            if (button != SpeakerStart.Button.NONE) {
                boolean play = button == SpeakerStart.Button.PLAY;
                PendingIntent press = PendingIntent.getService(this, play ? 4 : 3,
                        new Intent(play ? ACTION_PLAY : ACTION_PAUSE).setClass(this, SpeakerStartService.class),
                        PendingIntent.FLAG_IMMUTABLE);
                notice.addAction(new Notification.Action.Builder(null, play ? "Play" : "Pause", press).build());
            }
        }
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTICE_ID, notice.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTICE_ID, notice.build());
    }

    /**
     * The notice for what is under way now (SpeakerStart.noticeFor): the newest start's
     * "Starting … on …"; else the stand-in, or the hold's own "Starting … on …" while it waits
     * for the remote; with nothing left it goes. Never another start's text left over.
     */
    private void restoreNotice() {
        Job newest = null;
        for (Job j : jobs.values()) if (newest == null || j.tappedAt > newest.tappedAt) newest = j;
        Hold h = hold;
        try {
            switch (SpeakerStart.noticeFor(newest != null, h != null, h != null && h.standingIn)) {
                case NEWEST_START: enterForeground(starting(newest.title, newest.name), null); break;
                case STAND_IN: enterForeground(playing(h.title, h.name), h); break;
                case HOLD_STARTING: enterForeground(starting(h.title, h.name), null); break;
                default: stopForeground(STOP_FOREGROUND_REMOVE);
            }
        } catch (RuntimeException refused) {
            Log.w(TAG, "speaker widget: notice not updated: " + refused.getClass().getSimpleName());
        }
    }

    private void stopIfIdle() {
        if (!SpeakerStart.mayStop(jobs.size(), hold != null)) return;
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
        if (hold != null) endHold("service ended");
        if (io != null) io.shutdownNow();
        super.onDestroy();
    }

    private static String nz(String s) { return s == null ? "" : s; }
}
