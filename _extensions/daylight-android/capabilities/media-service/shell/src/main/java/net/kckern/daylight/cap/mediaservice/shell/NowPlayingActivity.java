package net.kckern.daylight.cap.mediaservice.shell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionToken;

import com.google.common.util.concurrent.ListenableFuture;

import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.CoverColor;
import net.kckern.daylight.shellkit.CoverFace;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DaylightTheme.Type;
import net.kckern.daylight.shellkit.ListItem;
import net.kckern.daylight.shellkit.NowPlayingNote;
import net.kckern.daylight.shellkit.ShareHandoff;
import net.kckern.daylight.shellkit.PayloadReady;
import net.kckern.daylight.shellkit.PlaylistArtwork;
import net.kckern.daylight.shellkit.Motion;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.ThemeColors;
import net.kckern.daylight.shellkit.UiTelemetry;
import net.kckern.daylight.shellkit.WindowClass;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Now playing: one player screen for this phone's own playback and for a screen's
 * session. Both are Media3 sessions behind one MediaController (DaylightMediaService for
 * the phone, RemoteControlService for a screen), so the screen below is the same either
 * way. A control is shown or enabled only when the target's player makes its command
 * available: what a target can do is declared there, never guessed here.
 *
 * Layout, after Plexamp (ops:docs/superpowers/specs/2026-11-26-phone-player-parity-design.md):
 * a slim top bar (close, where it plays, the D-pad for a screen); the stage, which holds
 * the cover (swipe it to skip), the lyrics or the queue in its place; the track's
 * loudness as the seek bar, with elapsed and remaining (tap: total) beside it; artist,
 * title, album and year, centred; the audio quality; one transport row (previous, a large
 * play in a disc of the cover's color, next; long items put back and forward 10 s at its
 * edges); and one row of icons: queue, lyrics, shuffle, more, repeat, output. The page
 * takes its colors from the cover (CoverColor, DaylightTheme.withAccent) over a soft,
 * blurred copy of it. A screen's volume is the hardware keys. The status line shows only
 * when something is not right, or a sleep timer is set.
 *
 * Not exported. Opened by this app only: the setup screen, a "player:" one-tap action
 * (through the payload's media/now-playing link) and both media notifications.
 */
public class NowPlayingActivity extends Activity {
    private static final String TAG = "Daylight-Media";
    static final String EXTRA_TARGET = "target";
    static final String LOCAL = "local";
    /** Open with the D-pad shown (a screen target only): the Connect tab's remote rows. */
    static final String EXTRA_PAD = "pad";
    private static final String PREFS = "daylight.nowplaying";
    private static final int WAVE_SAMPLES = TrackDetail.WAVE_SAMPLES;

    private enum Stage { ART, LYRICS, QUEUE, TEXT }

    private static final class Screen {
        final String id, name, type;
        Screen(String id, String name, String type) { this.id = id; this.name = name; this.type = type; }
    }

    /** The registry's device type as an icon: a picker row says what kind of thing it plays on. */
    static int iconFor(String type, String name) { return TargetPicker.iconFor(type, name); }

    private int targetIcon(String id) {
        if (LOCAL.equals(id)) return R.drawable.daylight_np_phone;
        for (Screen s : screens) if (s.id.equals(id)) return iconFor(s.type, s.name);
        return iconFor(prefs().getString("type:" + id, ""), nameOf(id));
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable ticker = this::tickPosition;
    private final Runnable clearVolumeLine = () -> { volumeLine = ""; render(); };
    private ExecutorService io;
    /** "The reading is here" posts, apart from io (share polling must not hold an anchor back). */
    private ExecutorService anchorIo;
    /** Artwork on its own thread: a slow screens list must not hold a cover back. */
    private ExecutorService artIo;
    /** The waveform and lyrics: never behind a screen poll or a cover. */
    private ExecutorService detailIo;
    private final Runnable reconnect = this::connect;
    /** While on screen with no controller, connect again after this long (doubling to 15 s). */
    private long reconnectMs = 1000;
    private boolean started;
    private String connectionLine = "";
    private final PayloadMedia media = new PayloadMedia();
    private final List<Screen> screens = new ArrayList<>();
    private String screensProblem = "";
    private String target = LOCAL;
    private String targetName = "This phone";
    private ListenableFuture<MediaController> pending;
    private MediaController controller;
    private String remoteStatus = "";
    /** The screen's reach as its session last said (IDLE, OFF, NOT_ON, …); empty for this phone. */
    private String remoteReach = "";
    /** The target's refused controls (RemoteControlService.EXTRA_LOCKED); "" for a screen. */
    private String remoteLocked = "";
    /** Over the stage while the screen has nothing to play: what to start there, or a way out. */
    private ScrollView startBox;
    private LinearLayout startList;
    private String startShownFor = "";
    /** What was just tapped, shown until the player has it (Starting); null when nothing is starting. */
    private Starting starting;
    /** A start that failed: its line stays under the real state, tappable to retry, until it is old. */
    private Starting failedStart;
    /** How long a failed start's line stays under the real state. */
    private static final long FAILED_LINE_MS = 20_000;
    /**
     * Drawn while there is no controller (FirstFrame): the mini player's entry on open, a
     * screen's remembered answer on a switch, the last state while reconnecting. Null once
     * a controller answers.
     */
    private FirstFrame frame;
    /** The last state drawn from a controller, kept for a reconnect. */
    private NowPlayingNote.Entry lastDrawn;
    /** An item this screen was opened to start on this phone (Starting.EXTRA_PLAY); sent once a controller connects. */
    private String playId;
    private boolean playShuffle;
    /** With playId: it plays as video (Starting.EXTRA_VIDEO) and, when playAt is 0 or more, from that place in ms. */
    private boolean playVideo;
    private long playAt = -1;
    /** With playId: it is loaded at its place and left paused (a text item handed back from a paused screen). */
    private boolean playPaused;
    /** A screen's last answer from the picker (ScreenMemory's encoding), sent with the TARGET command. */
    private String pickedSnapshot;
    /** The status line shows the sleep timer: it is refreshed with the clock. */
    private boolean statusIsSleep;
    /** The lyrics of a new track are being fetched: the lyrics stage stays, saying so. */
    private boolean lyricsLoading;
    /** The detail id wanted now, read by the detail threads to drop stale work. */
    private volatile String detailWant = "";
    /** Screen starts: a 30 s command must not hold the screens list or a cover. */
    private ExecutorService startIo;
    /** Now playing is on screen showing a start: a play service's failure toast would contradict it. */
    private static volatile boolean startShown;

    static boolean showingStart() { return startShown; }
    /** When the player's current item last changed (elapsed ms), to tell a new item from the one before the tap. */
    private long itemChangedAt = -1;
    /** When the controller connected (elapsed ms): what it saw from then on, it saw at that time or later. */
    private long connectedAt = -1;
    private String volumeLine = "";
    private String shownArtwork;

    private DaylightTheme base, theme;
    private int coverAccent = CoverColor.NONE;
    private Stage stage = Stage.ART;
    private final PositionClock clock = new PositionClock();
    private String clockItem = "";
    private TrackDetail.TimeDisplay timeDisplay = TrackDetail.TimeDisplay.REMAINING;
    /** The content id whose waveform, quality and lyrics are loaded (or loading). */
    private String detailFor = "";
    private String quality = "";
    private TrackDetail.Lyrics lyrics = TrackDetail.Lyrics.NONE;

    private FrameLayout root;
    private ImageView backdrop;
    private View backdropFade;
    private TextView targetLabel, title, artistLine, albumLine, qualityLine, status, elapsed, remaining, queueHeading;
    /** The playing item's metadata the name lines were drawn from; null when nothing plays. */
    private MediaMetadata namesMeta;
    /** The current chapter's title, the long-form title line ("" without chapters). */
    private String chapterName = "";
    /** Whether the by-line sits under the album line (a book) rather than above the title. */
    private boolean byLineBelow;
    /** "Chapter 4 of 12 · 9 min left in chapter" for a chaptered book; reserved (blank) for other long items. */
    private TextView chapterLine;
    /** The current item's chapters (none for music, or a book without any). */
    private Chapters chapters = Chapters.NONE;
    private int listedChapter = -1;
    private ImageView targetIcon, targetCaret, art, lyricsCover;
    /** On the cover when the track has lyrics: says so, and opens them. */
    private TextView lyricsBadge;
    private AspectFrame artFrame;
    // The video stage (VideoStage has the states): the picture in the cover's box, the cover as its poster.
    private final VideoStage videoStage = new VideoStage();
    private android.view.SurfaceView videoSurface;
    private android.widget.ProgressBar videoSpinner;
    private LinearLayout videoError;
    /** The error overlay's words and its Try again; the words become "Fixing this video… · m:ss" while home repairs the source. */
    private TextView errorWords, errorRetry;
    private String lastHealNotice = "";
    /** The controller the surface is attached to (a surface binds to one at a time), or null. */
    private MediaController surfaceOn;
    /** The surface the picture is on (the cover's or a talk's docked one); null when none is attached. */
    private android.view.SurfaceView surfaceView;
    /** A talk's picture docked in Watch and read (TalkPicture), and its mode (TalkStage: chosen; talkShown() is what shows). */
    private TalkPicture talkPicture;
    /** In two panes, a talk in Read has its cover above the deck where the picture would be (spec 7.2). */
    private ImageView sideCover;
    private TalkStage.Mode talkMode = TalkStage.Mode.BOTH;
    /** Show picture, beside Aa in Read (spec 7.2). */
    private ImageButton pictureButton;
    /** The picture wish last sent to the service on {@link #pictureSentTo} (TalkStage.ACTION_PICTURE); resent to a new controller. */
    private boolean pictureSent;
    private MediaController pictureSentTo;
    /** When Show picture asked for the picture (elapsedRealtime), until its first frame; -1 otherwise (text.picture firstFrameMs). */
    private long pictureAskedAt = -1;
    /** The talk whose picture could not be decoded: its track stays off and its sound goes on until Try again (TalkStage.keepsSound). */
    private String pictureFailedFor = "";
    // Fullscreen, rotation and picture-in-picture (VideoLayout and VideoLifecycle have the rules).
    private static final String VIDEO_BACKGROUND_KEY = "videoBackground";
    private LinearLayout col, topBar;
    private View blackout;
    private ImageButton fullscreenButton;
    /** The stage's corner radius (px) while it is the portrait cover frame; 0 over the whole window. */
    private float videoCorner;
    private FullscreenLayer fsLayer;
    private boolean fsActive;
    /** The first applyLayout has run: the surface is attached once, where the window wants it (VideoLayout.surfaceMayAttach). */
    private boolean layoutApplied;
    private VideoLayout.Mode layoutMode = VideoLayout.Mode.PORTRAIT_STAGE;
    /** The person asked for fullscreen (the corner button); the window follows when it has turned. */
    private boolean fullscreenFlag;
    private VideoLayout.Request orientationAsked = VideoLayout.Request.NONE;
    private boolean touching;
    private boolean inPip, resumedNow, overlayShown = true, hidePosted;
    private String pipKey = "";
    private final Runnable hideOverlay = () -> {
        hidePosted = false;
        if (!layoutMode.overlaysControls()) return;
        if (touching) { armAutoHide(false); return; }
        setOverlayShown(false);
    };
    /** The poster has faded away because the first frame came. */
    private boolean posterGone;
    /** The controls are dimmed so the picture has the page (a tap on the picture toggles it). */
    private boolean controlsDim;
    private LinearLayout pick, transport, bottom;
    private WaveformBar wave;
    private LyricsView lyricsView;
    /** The text stage of a text item (TextStage: header, the reading view, the compact transport). */
    private TextStage textStage;
    /** The item a tap's start just landed on and the position it landed at (a resume when far enough in); null after loadDetail. */
    private String landedId;
    private long landedAtMs = -1;
    /** Recreated with the text stage up (saved state): the first item opens on the text (TextStage.Rules.reopening). */
    private boolean reopenText;
    /** The text held across a recreate of this screen (not a process death): drawn again without asking home. */
    private RetainedText retainedText;
    /** When the item last stopped playing (elapsedRealtime), -1 while playing or never seen playing (ReadingLifecycle). */
    private long pausedAtMs = -1;
    private boolean wasPlaying;
    /** The keep-screen-on flag as last set, so the tick sets the window only on a change (null: not set yet). */
    private Boolean screenOnSet;

    /** What a recreate keeps of the drawn text: the item, its text and where it came from, and the place in it. */
    private static final class RetainedText {
        final String id;
        final TextModel model;
        final String from;
        final ReadingLayout.Anchor place;
        /** The reader had scrolled away (held): held again after the restore. */
        final boolean held;
        RetainedText(String id, TextModel model, String from, ReadingLayout.Anchor place, boolean held) {
            this.id = id; this.model = model; this.from = from; this.place = place; this.held = held;
        }
    }
    /** In lyrics' slot for a text item: opens the text stage (an open book). */
    private ImageButton textButton;
    /** Right of the top bar, on the text stage only: the text size sheet. */
    private TextView aaButton;
    /** The cover's badge says Text (a text item) rather than Lyrics. */
    private boolean badgeIsText;
    private ScrollView queueScroll;
    private LinearLayout queueBox;
    private LinearLayout queueList;
    /** This phone's queue in sections, or a screen's queue (QueueStage). */
    private QueueStage queueStage;
    private ImageButton close, playPause, prev, next, leftEdge, rightEdge, padToggle;
    private ImageButton queueButton, lyricsButton, shuffleButton, moreButton, repeatButton, outputButton;
    private TextView leftEdgeNumber, rightEdgeNumber, clearButton;
    /** In the shuffle slot for long items: the speed ("1.2×"); music has no speed. */
    private TextView speedButton;
    private FrameLayout leftEdgeBox, rightEdgeBox, stageBox;
    private LinearLayout player, pad;
    /** Under the stage: the seek bar, names, transport and icon row (gone while the queue is open). */
    private LinearLayout deck;
    /**
     * The supporting pane of a wide window (EXPANDED and up, the cover stage): the deck, or the
     * queue's strip, beside the stage instead of under it (NowPlayingPanes). Empty otherwise.
     */
    private LinearLayout side;
    /** The stage and the deck side by side (NowPlayingPanes.twoPane). */
    private boolean twoPane;
    /** The queue's strip: progress, the item, play/pause, next, and the queue button to close it. */
    private LinearLayout strip;
    private android.widget.ProgressBar stripProgress;
    private ImageView stripCover;
    private TextView stripTitle, stripBy;
    private ImageButton stripPlay, stripNext, stripQueue;
    private TextView padStatus;
    private boolean padShown;
    /** D-pad presses: one at a time, in order, apart from the player's reads and commands. */
    private ExecutorService padIo;
    private final Runnable clearPadStatus = this::render;
    /** Until when the pad's line shows a press's answer; after it, the screen's own status. */
    private long padLineUntil;
    /** A press still waiting this long is not sent: a late OK on a menu is worse than none (R5). */
    private static final long PAD_STALE_MS = 2000;
    private static final long PAD_REPEAT_FIRST_MS = 400, PAD_REPEAT_MS = 150;
    private final List<View> padSurfaces = new ArrayList<>();
    private TextView okKey, backLabel;
    private ImageView backIcon;
    private LinearLayout backKey;

    @Override protected void attachBaseContext(Context base) {
        super.attachBaseContext(DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // A sheet over what was there: it rises on open and falls back down on close.
        overridePendingTransition(R.anim.daylight_np_rise, R.anim.daylight_np_hold);
        net.kckern.daylight.shellkit.PlaylistArtwork.useKept(new java.io.File(getFilesDir(), "kept-art"));
        UiTelemetry.install(this);
        io = executor("Daylight-nowplaying");
        anchorIo = executor("Daylight-nowplaying-anchor");
        padIo = executor("Daylight-nowplaying-pad");
        artIo = executor("Daylight-nowplaying-art");
        // The waveform, chapters, lyrics and a text item's text are asked at the same time, never in a row.
        detailIo = Executors.newFixedThreadPool(4, r -> {
            Thread t = new Thread(r, "Daylight-nowplaying-detail");
            t.setDaemon(true);
            return t;
        });
        startIo = executor("Daylight-nowplaying-start");
        base = DaylightTheme.of(this);
        theme = base;
        timeDisplay = TrackDetail.TimeDisplay.of(prefs().getString("time", ""));
        ScreenShareHint.persistTo(new java.io.File(getFilesDir(), "share-hints.json"));
        buildViews();
        Object kept = getLastNonConfigurationInstance();
        if (kept instanceof RetainedText) retainedText = (RetainedText) kept;
        chooseInitialTarget(getIntent(), saved);
        // A start this screen was opened for runs once: not again on a rotation, a recreation
        // after the process was stopped, or a reopen from Recents.
        boolean fromHistory = getIntent() != null
                && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (saved == null && !fromHistory) { if (!takeShare(getIntent())) takeStarting(getIntent()); }
        else if (saved != null) { starting = Starting.restore(saved); restoreShare(saved); }
        else stripShare(getIntent());
        // The first frame: what the mini player (or a screen's last answer) already showed.
        if (saved == null && remote() && getIntent() != null && target.equals(getIntent().getStringExtra(EXTRA_TARGET))) {
            pickedSnapshot = getIntent().getStringExtra(RemoteControlService.EXTRA_SNAPSHOT);
        }
        if (starting == null) starting = fromNote(target);
        if (starting == null) frame = openingFrame(target);
        loadScreens();
        // Opened as a screen's remote (the phone home's Connect tab): the pad, at once.
        if (saved == null && getIntent() != null && getIntent().getBooleanExtra(EXTRA_PAD, false) && padHere()) showPad(true);
        if (saved == null) openPickerAsked(getIntent());
        render();
        openStageAsked(getIntent());
        Log.i(TAG, "now playing opened, target " + target + (frame != null ? ", first frame from " + frame.why : ""));
    }

    /**
     * Opened while the mini player shows a start that has not landed (tapped elsewhere, then
     * the bar tapped): Now playing shows that start too, never what played before it.
     */
    private static Starting fromNote(String target) {
        NowPlayingNote.Entry e = NowPlayingNote.forTarget(target);
        long now = SystemClock.elapsedRealtime();
        if (e == null || !e.starting || !net.kckern.daylight.shellkit.MiniPlayerState.shown(e, "", now)) return null;
        String title = NowPlayingNote.STARTING_TITLE.equals(e.title) ? "" : e.title;
        return new Starting(target, "", title, e.artist, e.artworkUrl, e.reportedAt);
    }

    /** What to draw before the controller answers for {@code id}: the mini player's entry, else a screen's last answer. */
    private FirstFrame openingFrame(String id) {
        // This target's own entry, not whichever is newer (a screen's note never seeds this phone).
        FirstFrame f = FirstFrame.seed(NowPlayingNote.forTarget(id), id);
        if (f != null || LOCAL.equals(id)) return f;
        ScreenMemory.Record r = ScreenMemory.decode(pickedSnapshot);
        if (r == null || !ScreenMemory.fresh(r.at, System.currentTimeMillis())) r = ScreenMemory.recall(this, id);
        return r == null ? null : FirstFrame.screen(r.snapshot(), id,
                r.elapsedAt(System.currentTimeMillis(), SystemClock.elapsedRealtime()));
    }

    /** A named event for the household log store (UiTelemetry: on disk first, sent when online). */
    private void note(String name, Object... kv) {
        JSONObject d = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) d.put((String) kv[i], kv[i + 1]);
            d.put("target", remote() ? "screen" : "local");
        } catch (Exception ignored) { }
        UiTelemetry.event("NowPlaying", name, d);
    }

    private static ExecutorService executor(String name) {
        return Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, name);
            t.setDaemon(true);
            return t;
        });
    }

    /** Set while the window is being replaced by the full screen: the stop that follows is not "the window was closed". */
    private boolean leavingPip;

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // The app was opened again while this floats in the picture-in-picture window: the window goes and the
        // full screen takes its place (a new instance on the same intent), the video playing on.
        if (intent != null && VideoLifecycle.reopenLeavesPip(inPip || isInPictureInPictureModeSafe())) {
            note("player.pip-left", "why", "reopened");
            leavingPip = true;
            Intent again = new Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            finish();
            try { startActivity(again); } catch (RuntimeException refused) { Log.w(TAG, "now playing: reopen failed: " + refused.getClass().getSimpleName()); }
            return;
        }
        setIntent(intent);
        String asked = intent == null ? "" : intent.getStringExtra(EXTRA_TARGET);
        if (asked != null && !asked.isEmpty() && !asked.equals(target)) switchTo(asked, namedIn(intent, asked), intent.getStringExtra(RemoteControlService.EXTRA_SNAPSHOT));
        else if (controller == null && pending == null && started) connect();
        if (!takeShare(intent)) takeStarting(intent);
        if (intent != null && intent.getBooleanExtra(EXTRA_PAD, false) && padHere()) showPad(true);
        openStageAsked(intent);
        openPickerAsked(intent);
        if (queueStage != null) queueStage.onResume();
    }

    /** The mini player's Play on…: Now playing opens with the target picker up. */
    private void openPickerAsked(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(net.kckern.daylight.shellkit.MiniPlayer.EXTRA_PICKER, false)) return;
        intent.removeExtra(net.kckern.daylight.shellkit.MiniPlayer.EXTRA_PICKER);
        main.post(this::openTargets);
    }

    /** A book page's Chapters: Now playing opens on its chapter list. */
    static final String EXTRA_STAGE = "np.stage";

    private void openStageAsked(Intent intent) {
        if (intent != null && "chapters".equals(intent.getStringExtra(EXTRA_STAGE))) {
            intent.removeExtra(EXTRA_STAGE);
            setStage(Stage.QUEUE);
            note("player.open-chapters");
        }
    }

    /** The target chosen here outlives a rotation; the opening intent's does not override it. */
    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(EXTRA_TARGET, target);
        if (starting != null) starting.save(out);
        saveShare(out);
        out.putString("stage", stage.name());
    }

    @Override protected void onRestoreInstanceState(Bundle saved) {
        super.onRestoreInstanceState(saved);
        String s = saved.getString("stage", "");
        Stage want = Stage.ART;
        for (Stage st : Stage.values()) if (st.name().equals(s)) want = st;
        // The text stage comes back as it was, Loading until the item is here, never the cover first
        // (the text is drawn again from what this screen held, or asked again after a process death).
        reopenText = want == Stage.TEXT;
        if (reopenText) textStage.reading().setLoading(TextWords.LOADING);
        // Through setStage, so the stage's views (and the queue's strip) match it after a rotation.
        stage = Stage.ART;
        if (want != Stage.ART) setStage(want);
    }

    /** A recreate (not a process death) keeps the drawn text: it is not asked of home again. */
    @Override public Object onRetainNonConfigurationInstance() {
        if (textStage == null || !textStage.hasText()) return null;
        return new RetainedText(textStage.id(), textStage.model(), textStage.from(),
                stage == Stage.TEXT ? textStage.reading().anchor() : null, !textStage.reading().following());
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // The bars come back after a dialog or a swipe: out again while the picture has the window.
        if (hasFocus && layoutMode.immersive()) hideSystemBars(true);
    }

    @Override protected void onResume() {
        super.onResume();
        resumedNow = true;
        // Back to a reading paused while away: the pause moment stays what it was (or none), never a fresh minute.
        boolean playingNow = active(controller);
        pausedAtMs = ReadingLifecycle.pausedAt(false, playingNow, pausedAtMs, SystemClock.elapsedRealtime());
        wasPlaying = playingNow;
        applyLayout();
    }

    @Override protected void onPause() {
        resumedNow = false;
        super.onPause();
        updateKeepScreenOn();
    }

    @Override protected void onStart() {
        super.onStart();
        started = true;
        registerPipReceiver();
        reconnectMs = 1000;
        connect();
        main.post(ticker);
        if (screens.isEmpty() || !screensProblem.isEmpty()) loadScreens();
        if (queueStage != null) queueStage.onResume();
        resumeShare();
    }

    @Override protected void onStop() {
        // Stopped while in the picture-in-picture window and never resumed: the window was closed.
        if (!leavingPip && VideoLifecycle.pausesOnPipClosed(inPip || isInPictureInPictureModeSafe(), isVideo(), resumedNow) && can(Player.COMMAND_PLAY_PAUSE)) {
            controller.pause();
            note("player.pip-closed");
        }
        // `pause`: a screen lock or a call stops a playing video here too (not when it is in the small window).
        if (VideoLifecycle.pausesOnStop(videoBackground(), active(controller), filmShown(), inPip || isInPictureInPictureModeSafe())
                && can(Player.COMMAND_PLAY_PAUSE)) {
            controller.pause();
            note("player.stop-paused");
        }
        started = false;
        startShown = false;
        // A text drawn with no sound yet is said now: a process killed in the background never reaches onDestroy.
        if (textStage != null) textStage.stopped();
        pauseShare();
        // Left before the controller connected (Back at once after a tap): the start still goes out.
        // A shared video that turned ready as the person left is not played behind their back.
        if (playId != null && ShareRun.isShareRequest(playId)) playId = null;
        if (playId != null && !remote()) handOff(playId, playShuffle, playVideo, playAt, playPaused);
        playId = null;
        playVideo = false;
        playAt = -1;
        playPaused = false;
        main.removeCallbacks(ticker);
        main.removeCallbacks(reconnect);
        disconnect();
        updateKeepScreenOn();
        unregisterPipReceiver();
        super.onStop();
    }

    @Override public void finish() {
        // Closed while the tapped item still starts: the mini player below shows it, "Starting…".
        if (starting != null && !starting.isShare()) {
            NowPlayingNote.starting(starting.target, targetName, starting.title, starting.subtitle, starting.art, SystemClock.elapsedRealtime(),
                    starting.mediaId);
        }
        super.finish();
        overridePendingTransition(R.anim.daylight_np_hold, R.anim.daylight_np_fall);
    }

    @Override protected void onDestroy() {
        main.removeCallbacks(sharePoll);
        main.removeCallbacks(hideOverlay);
        if (guardOff != null) { guardOff.run(); guardOff = null; }
        for (ExecutorService e : new ExecutorService[] { io, artIo, padIo, detailIo, startIo }) if (e != null) e.shutdownNow();
        // An anchor on its way still reaches the payload (it keeps it if home is away): not interrupted.
        if (anchorIo != null) anchorIo.shutdown();
        if (textStage != null) textStage.release();
        super.onDestroy();
    }

    /** Back leaves the lyrics or the queue for the cover before it leaves the screen. */
    @Override public void onBackPressed() {
        if (VideoLayout.backExitsFullscreen(layoutMode)) { toggleFullscreen(); return; }
        if (padShown) { showPad(false); return; }
        // Back only goes to the cover: it is not remembered as the person's choice of stage.
        if (stage != Stage.ART) { setStage(Stage.ART); return; }
        note("player.dismiss", "how", "back");
        super.onBackPressed();
    }

    /** Closes Now playing (it falls to the mini player), saying how: swipe, chevron or back. */
    private void dismiss(String how) {
        Log.i(TAG, "now playing dismissed by " + how);
        note("player.dismiss", "how", how);
        finish();
    }

    // ── swipe down to close ──────────────────────────────────────────────────

    private DismissGesture dismissRule;
    private android.view.VelocityTracker dismissVelocity;
    private float dismissX, dismissY;
    private boolean dismissArmed, dismissDragging, dismissSeeThrough;

    /**
     * Swipe down anywhere on the screen closes it (DismissGesture has the rules): the sheet
     * follows the finger and, let go far enough or flicked, falls to the mini player;
     * otherwise it springs back. Seen here, before any view, so the cover, the title and
     * empty space all take it; the view that had the touch is sent a cancel once the
     * drag is a dismiss.
     */
    @Override public boolean dispatchTouchEvent(MotionEvent e) {
        // Any touch while the controls are over the picture keeps them up a little longer.
        int act = e.getActionMasked();
        if (act == MotionEvent.ACTION_DOWN) touching = true;
        else if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) touching = false;
        // Every touch event keeps the controls up (a seek drag over 3 s must not hide them under the finger).
        if (layoutMode.overlaysControls() && overlayShown) armAutoHide(true);
        boolean mine = false;
        try { mine = dismissTouch(e); } catch (RuntimeException never) { /* the gesture never breaks the screen */ }
        return mine || super.dispatchTouchEvent(e);
    }

    private boolean dismissTouch(MotionEvent e) {
        if (root == null) return false;
        if (dismissRule == null) {
            dismissRule = new DismissGesture(getResources().getDisplayMetrics().density,
                    android.view.ViewConfiguration.get(this).getScaledTouchSlop());
        }
        int action = e.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            dismissX = e.getRawX();
            dismissY = e.getRawY();
            dismissDragging = false;
            dismissArmed = dismissMayStart((int) dismissX, (int) dismissY);
            if (dismissVelocity != null) dismissVelocity.clear(); else dismissVelocity = android.view.VelocityTracker.obtain();
        }
        if (!dismissArmed) return false;
        if (dismissVelocity != null) dismissVelocity.addMovement(e);
        float dx = e.getRawX() - dismissX, dy = e.getRawY() - dismissY;
        switch (action) {
            case MotionEvent.ACTION_POINTER_DOWN:
                if (!dismissDragging) dismissArmed = false;
                return dismissDragging;
            case MotionEvent.ACTION_MOVE:
                if (!dismissDragging) {
                    DismissGesture.Move m = dismissRule.decide(dx, dy);
                    if (m == DismissGesture.Move.NOT_MINE) { dismissArmed = false; return false; }
                    if (m == DismissGesture.Move.UNDECIDED) return false;
                    dismissDragging = true;
                    // The view that had the touch (the cover's skip, a row) lets go of it.
                    MotionEvent cancel = MotionEvent.obtain(e);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    super.dispatchTouchEvent(cancel);
                    cancel.recycle();
                    root.animate().cancel();
                    seeThrough(true);
                }
                root.setTranslationY(DismissGesture.offset(dy));
                return true;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL: {
                dismissArmed = false;
                if (!dismissDragging) return false;
                dismissDragging = false;
                float vy = 0;
                if (dismissVelocity != null) { dismissVelocity.computeCurrentVelocity(1000); vy = dismissVelocity.getYVelocity(); }
                if (action == MotionEvent.ACTION_UP && dismissRule.closes(dx, dy, root.getHeight(), vy)) {
                    tick(root);
                    dismiss("swipe");
                } else {
                    root.animate().translationY(0).setDuration(200)
                            .setInterpolator(new android.view.animation.DecelerateInterpolator())
                            .withEndAction(() -> seeThrough(false)).start();
                }
                return true;
            }
            default:
                return dismissDragging;
        }
    }

    /** Whether a touch at this point may become a swipe down to close. */
    private boolean dismissMayStart(int x, int y) {
        // A video fills the window (landscape, fullscreen, picture-in-picture): a drag there is not a close.
        if (!layoutMode.allowsDismissSwipe()) return false;
        boolean ownDrag = false, scrolledList = false;
        for (View v : viewsAt(root, x, y, new ArrayList<>())) {
            if (v.getTag(R.id.daylight_np_own_drag) != null) ownDrag = true;
            if (v.canScrollVertically(-1)) scrolledList = true;
        }
        boolean listStage = stage != Stage.ART;
        boolean atTop;
        if (stage == Stage.LYRICS) atTop = !lyricsView.canScrollVertically(-1);
        else if (stage == Stage.QUEUE) atTop = chapterList() ? !queueScroll.canScrollVertically(-1) : queueStage.atTop();
        else if (stage == Stage.TEXT) atTop = textStage.atTop();
        else atTop = true;
        return DismissGesture.mayStart(listStage, atTop, ownDrag, scrolledList);
    }

    /** Every shown view under the point, outermost first. */
    private static List<View> viewsAt(View v, int x, int y, List<View> out) {
        if (v == null || !v.isShown()) return out;
        android.graphics.Rect r = new android.graphics.Rect();
        if (!v.getGlobalVisibleRect(r) || !r.contains(x, y)) return out;
        out.add(v);
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = g.getChildCount() - 1; i >= 0; i--) {
                int before = out.size();
                viewsAt(g.getChildAt(i), x, y, out);
                if (out.size() > before) break;
            }
        }
        return out;
    }

    /**
     * While the sheet is dragged the screen below shows through (Android 11+: the window
     * turns translucent and its own background clear; the page keeps its own). Before 11 the
     * sheet moves over the page color. Undone when it springs back.
     */
    private void seeThrough(boolean on) {
        if (on == dismissSeeThrough || android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R) return;
        dismissSeeThrough = on;
        try {
            if (on) getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT));
            setTranslucent(on);
            if (!on) getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(base == null ? android.graphics.Color.BLACK : base.background));
        } catch (RuntimeException refused) {
            Log.i(TAG, "now playing: no see-through drag (" + refused.getClass().getSimpleName() + ")");
        }
    }

    /**
     * Lost or never got the player (the service was killed, a bind failed on a cold start):
     * say so and try again while the screen is open, rather than sit on disabled controls.
     */
    private void lostPlayer(String why) {
        connectionLine = why;
        render();
        if (!started) return;
        main.removeCallbacks(reconnect);
        main.postDelayed(reconnect, reconnectMs);
        Log.w(TAG, "now playing: " + why + ", again in " + reconnectMs + " ms");
        reconnectMs = Math.min(15_000, reconnectMs * 2);
    }

    // ── targets ──────────────────────────────────────────────────────────────

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    /** The seek bar's span for an item with chapters: Chapter (default) or Whole book, remembered (§12d). */
    private BarScope.Mode barMode() { return BarScope.mode(prefs().getString(BarScope.PREF, null)); }

    private BarScope.Span barSpan(long position, long duration) {
        if (chapters.isEmpty() || remote()) return BarScope.span(duration, null, null, position, BarScope.Mode.BOOK);
        return BarScope.span(duration, chapters.starts, chapters.ends, position, barMode());
    }

    /** The times either side of the bar: the chapter's elapsed and remaining in chapter mode, the file's otherwise. */
    private void setTimes(long position, long duration, float speed) {
        BarScope.Span s = barSpan(position, duration);
        long at = s.chapterMode ? Math.max(0, position - s.startMs) : position;
        long length = s.chapterMode ? s.lengthMs() : duration;
        elapsed.setText(clock(at));
        remaining.setText(timeDisplay.right(at, length, speed));
    }

    private void chooseBarMode() {
        BarScope.Mode now = barMode();
        net.kckern.daylight.shellkit.ItemSheet.of(this, "NowPlaying").heading("Progress bar", "What the seek bar spans in a book with chapters")
                .row(now == BarScope.Mode.CHAPTER ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_check : net.kckern.daylight.shellkit.R.drawable.daylight_ic_chapters,
                        "Chapter", "The current chapter, its time either side", () -> setBarMode(BarScope.Mode.CHAPTER))
                .row(now == BarScope.Mode.BOOK ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_check : net.kckern.daylight.shellkit.R.drawable.daylight_ic_progress_bar,
                        "Whole book", "The whole book, the current chapter marked", () -> setBarMode(BarScope.Mode.BOOK))
                .show();
    }

    private void setBarMode(BarScope.Mode m) {
        prefs().edit().putString(BarScope.PREF, BarScope.saved(m)).apply();
        note("player.progress-bar", "mode", BarScope.saved(m));
        tickPosition();
    }

    private void chooseInitialTarget(Intent intent, Bundle saved) {
        String asked = saved != null ? saved.getString(EXTRA_TARGET) : null;
        if (asked == null || asked.isEmpty()) asked = intent == null ? null : intent.getStringExtra(EXTRA_TARGET);
        if (asked == null || asked.isEmpty()) asked = prefs().getString(EXTRA_TARGET, LOCAL);
        target = asked;
        targetName = LOCAL.equals(asked) ? "This phone" : namedIn(intent, asked);
    }

    /** The name the opening screen passed for {@code id} (Starting.EXTRA_TARGET_NAME), else the one known here. */
    private String namedIn(Intent intent, String id) {
        String named = intent == null ? null : intent.getStringExtra(Starting.EXTRA_TARGET_NAME);
        if (named != null && !named.trim().isEmpty() && id.equals(intent.getStringExtra(EXTRA_TARGET))) {
            if (!LOCAL.equals(id)) prefs().edit().putString("name:" + id, named.trim()).apply();
            return named.trim();
        }
        return nameOf(id);
    }

    private String nameOf(String id) {
        if (LOCAL.equals(id)) return "This phone";
        for (Screen s : screens) if (s.id.equals(id)) return s.name;
        return prefs().getString("name:" + id, id);
    }

    /** @param snapshot the screen's answer the picker read (ScreenMemory's encoding), or null */
    private void switchTo(String id, String name, String snapshot) {
        Log.i(TAG, "now playing target " + id);
        closeSpeedSheet();
        if (!id.equals(target)) targetIntent.ask(name);
        note("player.target", "to", LOCAL.equals(id) ? "local" : id);
        disconnect();
        target = id;
        targetName = name;
        prefs().edit().putString(EXTRA_TARGET, id).putString("name:" + id, name).apply();
        setIntent(new Intent(getIntent()).putExtra(EXTRA_TARGET, id));
        main.removeCallbacks(reconnect);
        reconnectMs = 1000;
        connectionLine = "";
        remoteStatus = "";
        remoteReach = "";
        remoteLocked = "";
        shownArtwork = null;
        clock.reset();
        pickedSnapshot = snapshot;
        // From the first frame, what that target is playing (the picker's answer, the mini player's entry).
        ScreenMemory.Record picked = ScreenMemory.decode(snapshot);
        frame = picked != null && !LOCAL.equals(id)
                ? FirstFrame.screen(picked.snapshot(), id, picked.elapsedAt(System.currentTimeMillis(), SystemClock.elapsedRealtime()))
                : null;
        if (frame == null) frame = openingFrame(id);
        renderTargets();
        render();
        connect();
    }

    private void loadScreens() {
        io.execute(() -> {
            List<Screen> found = new ArrayList<>();
            String problem = "";
            try {
                JSONObject reply = new JSONObject(media.screens(6000));
                JSONArray items = reply.optJSONArray("items");
                for (int i = 0; items != null && i < items.length(); i++) {
                    JSONObject s = items.getJSONObject(i);
                    found.add(new Screen(s.getString("id"), s.optString("name", s.getString("id")), s.optString("type", "")));
                }
                if (!reply.optBoolean("ok", false)) problem = "Screens unavailable";
            } catch (Exception unavailable) {
                problem = "Can't reach home";
            }
            String p = problem;
            main.post(() -> {
                screens.clear();
                screens.addAll(found);
                SharedPreferences.Editor e = prefs().edit();
                for (Screen sc : found) e.putString("type:" + sc.id, sc.type);
                e.apply();
                screensProblem = p;
                if (!LOCAL.equals(target)) {
                    String named = nameOf(target);
                    // The pick was sent before the names were known: send it again, named.
                    if (!named.equals(targetName) && controller != null && controller.isConnected()) {
                        targetName = named;
                        Bundle args = new Bundle();
                        args.putString(RemoteControlService.EXTRA_DEVICE, target);
                        args.putString(RemoteControlService.EXTRA_NAME, named);
                        controller.sendCustomCommand(new SessionCommand(RemoteControlService.TARGET, Bundle.EMPTY), args);
                    }
                    targetName = named;
                }
                renderTargets();
                render();
            });
        });
    }

    // ── the controller ───────────────────────────────────────────────────────

    private boolean remote() { return !LOCAL.equals(target); }

    /**
     * The D-pad for this target: a remote one that takes input. A speaker is known by its locked "input" once its
     * session answers, and by its registry type before then (an idle speaker's answer carries no config).
     */
    private boolean padHere() {
        return padOffered(remote(), remoteLocked) && !speakerTarget(prefs().getString("type:" + target, ""), target);
    }

    /** This phone's player error, by cause: home unreachable (it retries) or the item itself. */
    private static String errorLine() {
        String why = PlaybackRecovery.statusNow();
        return why.isEmpty() ? PlaybackRecovery.WONT_PLAY : why;
    }

    /** After a contained Media3 failure (MainLoopGuard): drop this controller and build a new one. */
    private Runnable guardOff;

    private void connect() {
        if (guardOff == null) guardOff = MainLoopGuard.onContained(() -> {
            if (isFinishing() || isDestroyed()) return;
            disconnect();
            connect();
        });
        if (pending != null || controller != null) return;
        Class<?> service = remote() ? RemoteControlService.class : DaylightMediaService.class;
        final String forTarget = target;
        try {
            SessionToken token = new SessionToken(this, new ComponentName(this, service));
            pending = new MediaController.Builder(this, token)
                    .setListener(new MediaController.Listener() {
                        @Override public void onExtrasChanged(MediaController c, Bundle extras) {
                            if (c != controller) return;
                            long refusedAt = extras.getLong(Starting.EXTRA_REFUSED_AT, -1);
                            if (starting != null && refusedAt >= starting.askedAt) {
                                starting.fail(extras.getString(Starting.EXTRA_REFUSED_WHY, ""),
                                        net.kckern.daylight.shellkit.FailureWords.networkValidated(NowPlayingActivity.this));
                            }
                            remoteStatus = extras.getString(RemoteControlService.EXTRA_STATUS, "");
                            remoteReach = extras.getString(RemoteControlService.EXTRA_REACH, "");
                            remoteLocked = extras.getString(RemoteControlService.EXTRA_LOCKED, "");
                            render();
                        }
                        @Override public void onDisconnected(MediaController c) {
                            if (c == controller) {
                                controller = null;
                                if (surfaceOn == c) surfaceOn = null;   // the controller is gone with its surface binding
                                // The last state stays on screen, greyed, rather than "Nothing playing".
                                frame = FirstFrame.lost(lastDrawn);
                                lostPlayer("Reconnecting…");
                            }
                        }
                    })
                    .buildAsync();
            final ListenableFuture<MediaController> mine = pending;
            mine.addListener(() -> {
                if (mine != pending) return;
                pending = null;
                try {
                    MediaController c = mine.get();
                    if (!forTarget.equals(target) || isFinishing()) { c.release(); return; }
                    controller = c;
                    connectedAt = SystemClock.elapsedRealtime();
                    frame = null;
                    connectionLine = "";
                    reconnectMs = 1000;
                    c.addListener(new Player.Listener() {
                        @Override public void onEvents(Player player, Player.Events events) {
                            if (events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) || events.contains(Player.EVENT_TIMELINE_CHANGED)) {
                                itemChangedAt = SystemClock.elapsedRealtime();
                            }
                            render();
                        }
                        @Override public void onRenderedFirstFrame() { videoStage.onFirstFrame(); pictureFirstFrame(); render(); }
                        @Override public void onPlaybackStateChanged(int state) {
                            videoStage.onBuffering(state == Player.STATE_BUFFERING);
                            if (state == Player.STATE_READY) videoStage.onReady();
                            render();
                        }
                        @Override public void onIsPlayingChanged(boolean isPlaying) { if (isPlaying) videoStage.onPlaying(); render(); }
                        @Override public void onMediaItemTransition(MediaItem item, int reason) { closeSpeedSheet(); videoStage.onTransition(); render(); }
                        @Override public void onPlayerError(androidx.media3.common.PlaybackException error) { videoStage.onError(); talkPictureError(error); render(); }
                        @Override public void onVideoSizeChanged(androidx.media3.common.VideoSize size) { render(); }
                    });
                    // Every connect: a fresh controller has no surface (a rotation or onStart builds a new one).
                    syncVideoSurface();
                    if (remote()) {
                        Bundle args = new Bundle();
                        args.putString(RemoteControlService.EXTRA_DEVICE, target);
                        args.putString(RemoteControlService.EXTRA_NAME, targetName);
                        if (pickedSnapshot != null) args.putString(RemoteControlService.EXTRA_SNAPSHOT, pickedSnapshot);
                        pickedSnapshot = null;
                        c.sendCustomCommand(new SessionCommand(RemoteControlService.TARGET, Bundle.EMPTY), args);
                        watch(c, true);
                    }
                    playPending();
                    render();
                } catch (Exception failed) {
                    Log.w(TAG, "now playing: no media controller: " + failed.getClass().getSimpleName());
                    lostPlayer("Could not reach the player; trying again");
                }
            }, main::post);
        } catch (RuntimeException failed) {
            Log.w(TAG, "now playing: could not reach the media service: " + failed.getClass().getSimpleName());
            pending = null;
            lostPlayer("Could not reach the player; trying again");
        }
    }

    private void watch(MediaController c, boolean on) {
        Bundle args = new Bundle();
        args.putBoolean(RemoteControlService.EXTRA_ON, on);
        c.sendCustomCommand(new SessionCommand(RemoteControlService.WATCH, Bundle.EMPTY), args);
    }

    private void disconnect() {
        if (pending != null) { MediaController.releaseFuture(pending); pending = null; }
        MediaController c = controller;
        controller = null;
        if (c == null) return;
        // Detach the picture first: a surface must never stay attached to a released controller.
        detachVideoSurface(c);
        // A talk heard with this screen gone decodes sound only (spec 7.3): the service turns its video track off.
        sendPictureWanted(c, false);
        // Releasing the controller does not stop anything: the session keeps its player.
        if (remote() && c.isConnected()) watch(c, false);
        c.release();
    }

    /**
     * Attaches the picture to this phone's controller when a video is current, and takes it off
     * when it is not (spike A0: setVideoSurfaceView through the queue player works as is; a
     * surface binds to one controller at a time). A screen target never attaches. Idempotent:
     * called after every connect and from every render.
     */
    private void syncVideoSurface() {
        MediaController c = controller;
        MediaItem item = c == null || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        // A talk's picture is wanted only in its picture stages here (TalkStage.wantsSurface); a film as always.
        boolean talk = isTalk(item);
        TalkStage.Mode shown = talk ? talkShown(item) : TalkStage.Mode.READ;
        boolean picture = talk && TalkStage.wantsSurface(shown, stage == Stage.TEXT);
        videoStage.setItem(item != null && (NodeItems.isVideo(item) || picture), remote(), item == null ? "" : item.mediaId);
        // Watch and read draws on the docked picture's own surface; fullscreen (Watch) and a film on the cover's.
        android.view.SurfaceView target = talk && shown == TalkStage.Mode.BOTH ? talkPicture.surface() : videoSurface;
        boolean want = VideoLayout.surfaceMayAttach(layoutApplied, videoStage.wantsSurface() && c != null && c.isConnected() && c.isCommandAvailable(Player.COMMAND_SET_VIDEO_SURFACE));
        if (want) {
            if (surfaceOn != c || surfaceView != target) {
                detachVideoSurface(surfaceOn);
                try {
                    c.setVideoSurfaceView(target);
                    surfaceOn = c;
                    surfaceView = target;
                    videoStage.surfaceAttached(SystemClock.elapsedRealtime());
                    note("player.video-surface", "attached", true);
                } catch (RuntimeException refused) {
                    Log.w(TAG, "now playing: video surface refused: " + refused.getClass().getSimpleName());
                }
            }
        } else if (surfaceOn != null) {
            detachVideoSurface(surfaceOn);
        }
        syncVideoTrack(c);
    }

    /** Takes the picture off {@code c} (a no-op for null or a controller it is not on). */
    private void detachVideoSurface(MediaController c) {
        if (c == null || surfaceOn != c) return;
        android.view.SurfaceView view = surfaceView != null ? surfaceView : videoSurface;
        surfaceOn = null;
        surfaceView = null;
        try {
            c.clearVideoSurfaceView(view);
        } catch (RuntimeException gone) {
            Log.w(TAG, "now playing: video surface clear failed: " + gone.getClass().getSimpleName());
        }
        note("player.video-surface", "attached", false);
    }

    /**
     * Tells the service whether a talk's picture is wanted here (TalkStage.pictureWanted: a picture stage shows it on
     * an attached surface, and it has not failed). The service owns the video track (TalkStage.serviceTrackOn: off for
     * a talk unless wanted, on for anything else). Sent after every attach or detach when the wish changed, and again
     * to every new controller; never to a screen.
     */
    private void syncVideoTrack(MediaController c) {
        if (c == null || remote() || !c.isConnected()) return;
        MediaItem item = c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        boolean talk = isTalk(item);
        boolean wanted = talk && TalkStage.pictureWanted(talkShown(item), surfaceOn == c, pictureFailed(item));
        sendPictureWanted(c, wanted);
    }

    private void sendPictureWanted(MediaController c, boolean on) {
        if (c == null || remote() || !c.isConnected()) return;
        if (pictureSentTo == c && pictureSent == on) return;
        boolean first = pictureSentTo != c;
        pictureSentTo = c;
        pictureSent = on;
        Bundle args = new Bundle();
        args.putBoolean(TalkStage.ARG_ON, on);
        try {
            c.sendCustomCommand(new SessionCommand(TalkStage.ACTION_PICTURE, Bundle.EMPTY), args);
        } catch (RuntimeException refused) {
            Log.w(TAG, "now playing: picture wish not sent: " + refused.getClass().getSimpleName());
            pictureSentTo = null;
            return;
        }
        if (!first || on) {
            note("player.talk-video-track", "on", on);
            Log.i(TAG, "now playing: a talk's picture " + (on ? "wanted" : "not wanted"));
        }
    }


    // ── a conference talk's picture (spec 7) ───────────────────────────────────

    /** A conference talk: home's text kind {@code talk} (its stream may be the mp4 or the sound alone). */
    private static boolean isTalk(MediaItem item) { return TalkStage.TALK.equals(NodeItems.textKind(item)); }

    private MediaItem currentItem() {
        MediaController c = controller;
        return c == null || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
    }

    /** The talk's mode as it shows: Read wherever no picture can be shown here (TalkStage.effective). */
    private TalkStage.Mode talkShown(MediaItem item) {
        return TalkStage.effective(talkMode, remote(), NodeItems.hasPicture(item));
    }

    /** A talk in Watch: its picture fullscreen on the cover stage's layout. */
    private boolean watchingTalk() {
        MediaItem item = currentItem();
        return isTalk(item) && talkShown(item) == TalkStage.Mode.WATCH;
    }

    /** A film's picture is up: the small window, leaving and the video screen-on rule are for it, never for a talk's (spec 7.1). */
    private boolean filmShown() {
        MediaItem item = currentItem();
        return TalkStage.film(videoStage.state() != VideoStage.State.HIDDEN, NodeItems.textKind(item), NodeItems.hasPicture(item));
    }

    /** {@code player.stage}'s word: a talk's text stage is text+picture or text, its fullscreen picture-full (spec 14.1). */
    private String stageWord(Stage s) {
        MediaItem item = currentItem();
        if (isTalk(item)) {
            TalkStage.Mode shown = talkShown(item);
            if (s == Stage.TEXT) return TalkStage.stageWord(shown == TalkStage.Mode.WATCH ? TalkStage.Mode.BOTH : shown);
            if (s == Stage.ART && shown == TalkStage.Mode.WATCH) return TalkStage.stageWord(TalkStage.Mode.WATCH);
        }
        return s.name().toLowerCase(Locale.ROOT);
    }

    /**
     * Each render: a talk's mode follows the window. Watch and read on the text stage goes to Watch
     * when a phone turns to landscape (not in two panes); Watch comes back to Watch and read when it is
     * upright with no fullscreen asked (Exit fullscreen, Back, or turned back), or when no picture can
     * show any more (kept, a screen, the sound alone: the text, spec 7.7).
     */
    private void settleTalk() {
        MediaItem item = currentItem();
        if (!isTalk(item)) return;
        if (talkMode == TalkStage.Mode.WATCH && talkShown(item) != TalkStage.Mode.WATCH) {
            talkMode = TalkStage.Mode.BOTH;
            if (stage == Stage.ART) setStage(Stage.TEXT);
            return;
        }
        TalkStage.Mode next = talkMode;
        if (talkMode == TalkStage.Mode.BOTH && stage == Stage.TEXT && talkShown(item) == TalkStage.Mode.BOTH) {
            // Two panes win (spec 5.2): at 840 dp and wider a turn keeps the text in the main pane, the picture beside it.
            boolean wide = WindowClass.of(getResources().getConfiguration().screenWidthDp).atLeast(WindowClass.EXPANDED);
            next = TalkStage.onRotate(talkMode, isLandscape(), wide);
        } else if (talkMode == TalkStage.Mode.WATCH) {
            next = TalkStage.settle(talkMode, isLandscape(), fullscreenFlag);
        }
        if (next != talkMode) enterTalkMode(next, next == TalkStage.Mode.WATCH ? "fullscreen" : "exit");
    }

    /** Moves a talk to {@code next} (Watch on the cover stage's fullscreen layout, else the text stage) and says so. */
    private void enterTalkMode(TalkStage.Mode next, String action) {
        talkMode = next;
        Stage want = next == TalkStage.Mode.WATCH ? Stage.ART : Stage.TEXT;
        if (stage != want) setStage(want);
        else noteTalkStage();
        note("text.picture", "action", action);
        render();
    }

    private void noteTalkStage() {
        String word = stageWord(stage);
        Log.i(TAG, "now playing stage " + word);
        note("player.stage", "to", word);
        syncPictureButton();
    }

    /** Hide picture: Read, remembered for talks; the surface goes and the video track with it at the next render. */
    private void hidePicture() {
        talkMode = TalkStage.Mode.READ;
        pictureAskedAt = -1;
        rememberTalk();
        note("text.picture", "action", "hide");
        noteTalkStage();
        render();
    }

    /**
     * Show picture: Watch and read, remembered. Over the sound alone (the rendition, a kept copy's too)
     * the service swaps the same item to its mp4 in place, at the same place, the queue untouched;
     * offline the words say the picture needs home (spec 12).
     */
    private void showPicture() {
        MediaController c = controller;
        MediaItem item = currentItem();
        if (c == null || !isTalk(item) || remote()) return;
        TalkStage.Show what = TalkStage.onShowPicture(online(), NodeItems.hasPicture(item));
        if (what == TalkStage.Show.NEEDS_HOME) {
            snack(TextWords.PICTURE_OFFLINE);
            Log.i(TAG, "now playing: show picture offline on the sound alone");
            return;
        }
        if (what == TalkStage.Show.SWAP) {
            String why = DaylightMediaService.showTalkPicture(item.mediaId);
            if (!why.isEmpty()) {
                Log.w(TAG, "now playing: show picture: no swap (" + why + ")");
                note("player.talk-picture-swap", "why", why);
                return;
            }
        }
        talkMode = TalkStage.Mode.BOTH;
        rememberTalk();
        pictureAskedAt = SystemClock.elapsedRealtime();
        noteTalkStage();
        render();
    }

    /** Whether the phone has a network now (Show picture over the sound alone needs home). */
    private boolean online() {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        if (cm == null) return true;
        android.net.Network n = cm.getActiveNetwork();
        android.net.NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
        return caps != null && caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    /** The picture's Fullscreen icon: Watch, asking the window to turn when it is upright. */
    private void pictureFullscreen() {
        talkMode = TalkStage.Mode.WATCH;
        // The request first: the render setStage makes must see fullscreen asked, or Watch would settle straight back.
        if (!isLandscape() && !fullscreenFlag) toggleFullscreen();
        enterTalkMode(TalkStage.Mode.WATCH, "fullscreen");
    }

    /** {@code stage.text.talk}: both or read (never watch). */
    private void rememberTalk() {
        getSharedPreferences(TextPrefs.PREFS, MODE_PRIVATE).edit()
                .putString(TextPrefs.stageKey(TalkStage.TALK), TalkStage.remembered(talkMode)).apply();
    }

    private boolean pictureFailed(MediaItem item) {
        return item != null && !pictureFailedFor.isEmpty() && pictureFailedFor.equals(item.mediaId);
    }

    /**
     * A player error while a talk's picture shows: a decoder's, once per item, gives the picture up
     * (its track off) and plays the sound on from where it was; the picture's place says
     * "Couldn't play the picture · Try again" (spec 12).
     */
    private void talkPictureError(androidx.media3.common.PlaybackException error) {
        MediaController c = controller;
        MediaItem item = currentItem();
        if (c == null || !c.isConnected() || remote() || !isTalk(item)) return;
        boolean shown = surfaceOn == c && talkShown(item) != TalkStage.Mode.READ;
        if (!TalkStage.keepsSound(error.errorCode, shown, pictureFailed(item))) return;
        // The service owns the recovery (track off, then prepare): this screen only asks for it.
        if (!DaylightMediaService.recoverTalkPicture(item.mediaId)) return;
        pictureFailedFor = item.mediaId;
        pictureAskedAt = -1;
        Log.w(TAG, "now playing: a talk's picture failed (" + error.getErrorCodeName() + "); the sound goes on");
        note("player.talk-picture-error", "code", error.getErrorCodeName());
        syncVideoTrack(c);
    }

    /** The first frame after Show picture: {@code text.picture} with how long it took (spec 15: 1 s). */
    private void pictureFirstFrame() {
        if (pictureAskedAt < 0) return;
        long ms = SystemClock.elapsedRealtime() - pictureAskedAt;
        pictureAskedAt = -1;
        note("text.picture", "action", "show", "firstFrameMs", ms);
        Log.i(TAG, "now playing: picture first frame in " + ms + " ms");
    }

    /** Show picture sits beside Aa on a talk's text stage in Read, on this phone. */
    private void syncPictureButton() {
        if (pictureButton == null) return;
        MediaItem item = currentItem();
        boolean show = stage == Stage.TEXT && isTalk(item) && !remote() && talkShown(item) == TalkStage.Mode.READ;
        pictureButton.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    /** The docked picture in Watch and read: in the text stage in one column, above the deck in two panes. */
    private void renderTalkPicture(VideoStage.State state, androidx.media3.common.VideoSize size) {
        if (talkPicture == null) return;
        MediaItem item = currentItem();
        boolean docked = isTalk(item) && stage == Stage.TEXT && talkShown(item) == TalkStage.Mode.BOTH;
        talkPicture.setVisibility(docked ? View.VISIBLE : View.GONE);
        textStage.showDock(docked && !twoPane);
        syncPictureButton();
        boolean cover = twoPane && isTalk(item) && stage == Stage.TEXT && talkShown(item) == TalkStage.Mode.READ;
        if (sideCover != null) {
            if (cover && sideCover.getDrawable() != art.getDrawable()) sideCover.setImageDrawable(art.getDrawable());
            sideCover.setVisibility(cover ? View.VISIBLE : View.GONE);
        }
        if (!docked) return;
        talkPicture.setRatio(VideoStage.frameRatio(size.width, size.height, size.pixelWidthHeightRatio));
        talkPicture.setPoster(art.getDrawable());
        talkPicture.render(state);
    }

    /** Puts the docked picture where the panes want it; its surface is taken off first (it attaches again on the render). */
    private void placeTalkPicture() {
        if (talkPicture == null) return;
        ViewGroup want = twoPane ? side : textStage.dock();
        if (talkPicture.getParent() == want) return;
        if (surfaceView == talkPicture.surface()) detachVideoSurface(surfaceOn);
        if (talkPicture.getParent() != null) ((ViewGroup) talkPicture.getParent()).removeView(talkPicture);
        if (twoPane) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.bottomMargin = dp(Space.M);
            side.addView(talkPicture, 0, lp);
            if (sideCover.getParent() == null) {
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(-1, -2);
                clp.bottomMargin = dp(Space.M);
                side.addView(sideCover, 1, clp);
            }
        } else {
            textStage.dock().addView(talkPicture, new FrameLayout.LayoutParams(-1, -2));
        }
    }

    /** The stage's view for the state: the picture's shape, the poster, the wait and the error. Main thread. */
    /** The small window must not keep a stale frame once playback stopped or ended or the item is not a video. */
    private void closePipWhenNothingToShow() {
        MediaController c = controller;
        if (!(inPip || isInPictureInPictureModeSafe()) || c == null || !c.isConnected() || leavingPip) return;
        if (VideoLifecycle.keepsPip(isVideo(), c.getPlaybackState(), c.getPlayerError() != null, !VideoHeal.notice().isEmpty())) return;
        note("player.pip-left", "why", "nothing-to-show");
        finish();
    }

    /** A screen's video poster frame once its bitmap is measured (height over width); 0 until then (ArtFrame). */
    private float remoteArtRatio;
    private boolean remoteArtBackdrop;

    /** The item's art: a video's landscape backdrop when it has one (ArtFrame.pick), else its cover. */
    private Uri pickArt(androidx.media3.common.MediaMetadata meta) {
        String backdrop = meta.extras == null ? "" : meta.extras.getString(NodeItems.EXTRA_BACKDROP, "");
        remoteArtBackdrop = backdrop != null && backdrop.startsWith("https://");
        String url = ArtFrame.pick(isVideo(), backdrop, meta.artworkUri == null ? "" : meta.artworkUri.toString());
        return url == null || url.isEmpty() ? null : Uri.parse(url);
    }

    private float remoteArtPlaceholder() {
        MediaController c = controller;
        MediaItem item = c == null ? null : c.getCurrentMediaItem();
        boolean film = item != null && item.mediaId != null && shareOf(item) == null;
        return ArtFrame.placeholder(true, remoteArtBackdrop, film);
    }

    private void renderVideoStage() {
        VideoStage.State state = videoStage.state();
        // A screen's video has no surface here: its poster in the picture's 16:9 frame, never music's square cover.
        boolean remoteVideo = remote() && isVideo();
        boolean video = state != VideoStage.State.HIDDEN || remoteVideo;
        MediaController c = controller;
        androidx.media3.common.VideoSize size = c == null ? androidx.media3.common.VideoSize.UNKNOWN : c.getVideoSize();
        if (c != null) videoStage.onTick(c.isPlaying(), size.width > 0 && size.height > 0, SystemClock.elapsedRealtime());
        state = videoStage.state();
        // A talk's picture that could not be decoded says so while its sound goes on.
        if (state != VideoStage.State.HIDDEN && pictureFailed(c == null ? null : c.getCurrentMediaItem())) state = VideoStage.State.ERROR;
        // Gone while the error overlay is up: nothing of the picture shows round the overlay's corners.
        videoSurface.setVisibility(VideoErrors.surfaceShows(state) ? View.VISIBLE : View.GONE);
        artFrame.setRatio(remoteVideo ? (remoteArtRatio > 0 ? remoteArtRatio : remoteArtPlaceholder())
                : video ? VideoStage.frameRatio(size.width, size.height, size.pixelWidthHeightRatio) : 1f);
        FrameLayout.LayoutParams frameLp = (FrameLayout.LayoutParams) artFrame.getLayoutParams();
        if (frameLp.gravity != VideoLayout.frameGravity(video)) { frameLp.gravity = VideoLayout.frameGravity(video); artFrame.setLayoutParams(frameLp); }
        videoSpinner.setVisibility(state == VideoStage.State.BUFFERING ? View.VISIBLE : View.GONE);
        // While home repairs a refused source the overlay says so, with the time and no Try again (VideoErrorLadder).
        // No m:ss clock in the words: nothing re-renders the stage while a heal is waiting, so it would sit frozen.
        String heal = FullscreenPill.withoutClock(VideoHeal.notice());
        lastHealNotice = heal;
        boolean healing = !heal.isEmpty() && video && !remoteVideo;
        errorWords.setText(healing ? heal : isTalk(c == null ? null : c.getCurrentMediaItem()) ? TextWords.PICTURE_ERROR : "Couldn\u2019t play this video");
        errorRetry.setVisibility(healing ? View.GONE : View.VISIBLE);
        videoError.setVisibility(state == VideoStage.State.ERROR || healing ? View.VISIBLE : View.GONE);
        boolean gone = videoStage.hidesPoster();
        if (gone && !posterGone) {
            posterGone = true;
            art.animate().cancel();
            art.animate().alpha(0f).setDuration(220).start();
        } else if (!gone && posterGone) {
            posterGone = false;
            art.animate().cancel();
            art.setAlpha(1f);
        }
        renderTalkPicture(state, size);
        if (!video && controlsDim) setControlsDim(false);
        artFrame.setContentDescription(video && !remoteVideo ? "Video. Tap to dim or show the controls"
                : "Cover. Tap for lyrics; swipe left for next, right for previous");
    }

    /** Try again on the error: ask the player to prepare the same item again. */
    private void retryVideo() {
        MediaController c = controller;
        if (c == null || !c.isConnected()) return;
        // A talk's picture given up while its sound went on: the track again, nothing else restarted.
        if (pictureFailed(c.getCurrentMediaItem())) {
            DaylightMediaService.retryTalkPicture(pictureFailedFor);
            pictureFailedFor = "";
            note("player.video-retry", "talk", true);
            videoStage.tryAgain();
            render();
            return;
        }
        note("player.video-retry");
        videoStage.tryAgain();
        c.prepare();
        c.play();
        render();
    }

    /** Dims the deck (its controls stay in place and live) so the picture has the page, or brings it back. */
    private void setControlsDim(boolean dim) {
        controlsDim = dim;
        deck.animate().cancel();
        deck.animate().alpha(dim ? 0.3f : 1f).setDuration(160).start();
        note("player.video-controls", "dim", dim);
    }

    // ── fullscreen, rotation and picture-in-picture ────────────────────────────

    private boolean isLandscape() {
        return getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
    }

    private boolean isInPictureInPictureModeSafe() {
        try { return android.os.Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode(); } catch (RuntimeException e) { return false; }
    }

    private int[] videoSize() {
        MediaController c = controller;
        androidx.media3.common.VideoSize size = c == null ? androidx.media3.common.VideoSize.UNKNOWN : c.getVideoSize();
        return new int[] { size.width, size.height };
    }

    /** A rotation does not recreate this screen (the manifest says so): the layout follows, and the theme if the system's changed. */
    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // The text reflows: back to the same block and the same fraction into it, not the same pixel (a following view goes to the mark).
        ReadingLayout.Anchor place = stage == Stage.TEXT && textStage.hasText() ? textStage.reading().anchor() : null;
        base = DaylightTheme.of(this);
        theme = base.withAccent(coverAccent);
        applyTheme();
        note("player.configuration", "landscape", isLandscape());
        applyLayout();
        applyPanes();
        if (place != null) textStage.reading().restore(place);
        // The render settles a talk's mode for the turned window (settleTalk: Watch and read <-> Watch).
        render();
    }

    /**
     * The window's arrangement (NowPlayingPanes): one column up to MEDIUM, no wider than 720 dp and
     * centred between the window class's margins; from EXPANDED up the stage and the deck side by
     * side. Only for the cover stage: fullscreen, the small window and the controls over a picture
     * keep the column as applyMode sets it. Moves only the deck and the strip, between the column
     * and the supporting pane; called from applyMode (before its own layout of the deck) and on
     * every configuration change, so a resize that keeps the mode re-arranges too.
     */
    private void applyPanes() {
        if (root == null || side == null) return;
        Configuration cfg = getResources().getConfiguration();
        int windowDp = cfg.screenWidthDp;
        WindowClass wc = WindowClass.of(windowDp);
        boolean portraitStage = layoutMode == VideoLayout.Mode.PORTRAIT_STAGE && !inPip;
        boolean want = NowPlayingPanes.twoPane(wc, portraitStage);
        int sideDp = NowPlayingPanes.sideDp(windowDp, wc, want);
        if (portraitStage) col.setPadding(dp(sideDp), dp(Space.XS), dp(sideDp), dp(Space.M));
        if (want != twoPane) {
            twoPane = want;
            note("player.panes", "two", want, "windowDp", windowDp, "class", wc.name().toLowerCase(Locale.ROOT));
            LinearLayout.LayoutParams stripLp = (LinearLayout.LayoutParams) strip.getLayoutParams();
            ((ViewGroup) deck.getParent()).removeView(deck);
            ((ViewGroup) strip.getParent()).removeView(strip);
            if (want) {
                player.setOrientation(LinearLayout.HORIZONTAL);
                player.setGravity(Gravity.CENTER_VERTICAL);
                stageBox.setLayoutParams(new LinearLayout.LayoutParams(0, -1, 1));
                side.addView(deck, new LinearLayout.LayoutParams(-1, -2));
                side.addView(strip, stripLp);
                player.addView(side, new LinearLayout.LayoutParams(0, -1));
            } else {
                player.removeView(side);
                player.setOrientation(LinearLayout.VERTICAL);
                player.setGravity(Gravity.NO_GRAVITY);
                stageBox.setLayoutParams(new LinearLayout.LayoutParams(-1, 0, 1));
                player.addView(deck, new LinearLayout.LayoutParams(-1, -2));
                player.addView(strip, stripLp);
            }
            if (!layoutMode.hidesAllChrome()) {
                QueueChrome chrome = QueueChrome.of(stage == Stage.QUEUE, stage == Stage.TEXT, twoPane);
                deck.setVisibility(chrome.deck ? View.VISIBLE : View.GONE);
                strip.setVisibility(chrome.strip ? View.VISIBLE : View.GONE);
            }
        }
        // The text has the main pane in two panes (no header or compact transport of its own then).
        textStage.setTwoPane(twoPane);
        // A talk's picture sits above the deck in the supporting pane there, under the header in one column.
        placeTalkPicture();
        if (twoPane) {
            // The supporting pane a column wide, the class's gutter between it and the stage.
            LinearLayout.LayoutParams slp = (LinearLayout.LayoutParams) side.getLayoutParams();
            int width = dp(NowPlayingPanes.supportingDp(windowDp - 2 * sideDp)), gap = dp(wc.gutterDp());
            if (slp.width != width || slp.getMarginStart() != gap) {
                slp.width = width;
                slp.setMarginStart(gap);
                side.setLayoutParams(slp);
            }
        }
    }

    /** Picks the stage's geometry for the window and applies it when it changed. Main thread; every render. */
    private void applyLayout() {
        if (root == null) return;
        VideoStage.State vs = videoStage.state();
        boolean picture = VideoLayout.pictureShown(inPip, vs, stage == Stage.ART, padShown);
        // The fullscreen request ends with the video (or with a screen taking over), judged only from a live controller:
        // between connections the stage reads HIDDEN for a moment and that must not drop the request.
        if (fullscreenFlag && vs == VideoStage.State.HIDDEN && !inPip && controller != null && controller.isConnected()) endFullscreenRequest();
        if (orientationAsked != VideoLayout.Request.NONE && VideoLayout.releaseRequest(orientationAsked, isLandscape())) {
            orientationAsked = VideoLayout.Request.NONE;
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
        int[] size = videoSize();
        VideoLayout.Mode m = VideoLayout.of(picture ? MediaKind.VIDEO : MediaKind.MUSIC, isLandscape(), fullscreenFlag, inPip, size[0], size[1]);
        if (m != layoutMode) {
            layoutMode = m;
            applyMode();
        }
        if (layoutMode == VideoLayout.Mode.LANDSCAPE_FULL) compactDeck();
        if (!layoutApplied) { layoutApplied = true; syncVideoSurface(); }
        syncFullscreenButton(vs);
        syncFullscreenLayer();
        syncOverlay();
        updateKeepScreenOn();
        updatePipParams();
    }

    /**
     * True fullscreen: the picture's surface moves into the edge-to-edge layer (FullscreenLayer), the portrait
     * column steps aside, and the window may extend under a cutout (Fill) while Fit keeps clear of it.
     */
    private void setFullscreenLayer(boolean on) {
        if (on == fsActive) return;
        fsActive = on;
        detachVideoSurface(surfaceOn);
        if (on) {
            artFrame.removeView(videoSurface);
            artFrame.removeView(videoSpinner);
            fsLayer.adopt(videoSurface, videoSpinner);
        } else {
            ((ViewGroup) videoSurface.getParent()).removeView(videoSurface);
            ((ViewGroup) videoSpinner.getParent()).removeView(videoSpinner);
            artFrame.addView(videoSurface, 0, new FrameLayout.LayoutParams(-1, -1));
            artFrame.addView(videoSpinner, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
        }
        // The HD mark goes with the picture: in the fullscreen layer, over its own controls' layer; back in the frame after.
        if (upgradeMark != null) {
            ((ViewGroup) upgradeMark.getParent()).removeView(upgradeMark);
            FrameLayout.LayoutParams ml = new FrameLayout.LayoutParams(-2, dp(Space.L), Gravity.BOTTOM | Gravity.START);
            if (on) fsLayer.addView(upgradeMark, ml); else artFrame.addView(upgradeMark, ml);
            insetHeight = -1;
        }
        col.setVisibility(on ? View.GONE : View.VISIBLE);
        fsLayer.setActive(on);
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            android.view.WindowManager.LayoutParams wl = getWindow().getAttributes();
            wl.layoutInDisplayCutoutMode = on ? android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    : android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
            getWindow().setAttributes(wl);
        }
        syncVideoSurface();
    }

    /** Each render while fullscreen: the item's words, the decoded size and the status pill. */
    private void syncFullscreenLayer() {
        if (!fsActive || controller == null) return;
        MediaController c = controller;
        MediaItem item = c.getCurrentMediaItem();
        if (item != null) {
            CharSequence t = item.mediaMetadata.title, sub = item.mediaMetadata.artist;
            fsLayer.setItem(item.mediaId == null ? "" : item.mediaId, t == null ? "" : t.toString(), sub == null ? "" : sub.toString());
        }
        fsLayer.setVideoSize(c.getVideoSize());
        // While home repairs a refused source or a decoder is swapped, the pill says so (the error overlay sits in the hidden column).
        String heal = VideoHeal.notice();
        CharSequence line = FullscreenPill.text(heal, videoStage.state() == VideoStage.State.ERROR, status == null ? "" : status.getText().toString());
        fsLayer.setStatus(line);
    }

    private void applyMode() {
        VideoLayout.Mode m = layoutMode;
        note("player.video-layout", "mode", m.name().toLowerCase(Locale.ROOT));
        boolean full = m != VideoLayout.Mode.PORTRAIT_STAGE;
        // One column or two panes first: the deck is back in the column before it is laid over a picture.
        applyPanes();
        hideSystemBars(m.immersive());
        blackout.setVisibility(full ? View.VISIBLE : View.GONE);
        setFullscreenLayer(m == VideoLayout.Mode.LANDSCAPE_FULL && !remote());
        topBar.setVisibility(m.hidesAllChrome() ? View.GONE : View.VISIBLE);
        if (m.hidesAllChrome()) { deck.setVisibility(View.GONE); strip.setVisibility(View.GONE); }
        else {
            QueueChrome chrome = QueueChrome.of(stage == Stage.QUEUE, stage == Stage.TEXT, twoPane);
            deck.setVisibility(chrome.deck ? View.VISIBLE : View.GONE);
            strip.setVisibility(chrome.strip ? View.VISIBLE : View.GONE);
        }
        // The cover stage's margins are the window class's (applyPanes); over a picture 24 dp, none in the small window.
        if (full) {
            int inset = m == VideoLayout.Mode.PIP ? 0 : dp(Space.XL);
            col.setPadding(inset, 0, inset, 0);
        }
        // The deck over the bottom of the picture: its own height pulled back out of the stage's.
        LinearLayout.LayoutParams dlp = (LinearLayout.LayoutParams) deck.getLayoutParams();
        LinearLayout.LayoutParams tlp = (LinearLayout.LayoutParams) topBar.getLayoutParams();
        LinearLayout.LayoutParams plp = (LinearLayout.LayoutParams) player.getLayoutParams();
        boolean over = m.overlaysControls();
        plp.height = 0;
        plp.weight = 1;
        dlp.topMargin = over ? -Math.max(0, deck.getHeight()) : 0;
        plp.topMargin = over ? -dp(48) : 0;
        if (over) {
            // The stage and deck get the whole column (a negative margin adds nothing to a weighted share).
            int whole = VideoLayout.overlaidPlayerHeight(col.getHeight(), col.getPaddingTop(), col.getPaddingBottom());
            if (whole > 0) { plp.height = whole; plp.weight = 0; }
        }
        deck.setLayoutParams(dlp);
        player.setLayoutParams(plp);
        topBar.setLayoutParams(tlp);
        View seekRow = deck.getChildAt(0);
        ((LinearLayout.LayoutParams) seekRow.getLayoutParams()).topMargin = over ? dp(Space.XS) : dp(Space.L);
        ((LinearLayout.LayoutParams) transport.getLayoutParams()).topMargin = over ? 0 : dp(Space.L);
        ((LinearLayout.LayoutParams) bottom.getLayoutParams()).topMargin = over ? 0 : dp(Space.M);
        restyleOverlay();
        overlayShown = true;
        for (View v : new View[] { deck, topBar, fullscreenButton }) { v.animate().cancel(); v.setAlpha(1f); }
        // The deck's own height is not known in the new window until it has been laid out once (deckFit): no flash before.
        if (over) { deckFitted = false; deck.setAlpha(0f); }
        if (!m.hidesAllChrome() && QueueChrome.of(stage == Stage.QUEUE, stage == Stage.TEXT, twoPane).deck) deck.setVisibility(View.VISIBLE);
        if (!over) main.removeCallbacks(hideOverlay);
        hidePosted = false;
        artFrame.setBackground(null);
        artFrame.invalidateOutline();
        applyTheme();
        render();
    }

    /**
     * Over the picture (fullscreen) the deck and the top bar sit on a dark scrim: their ink is
     * white with a soft shadow whatever the theme (VideoLayout.overlayInk), and the lone icons
     * (close, the fullscreen button) get a soft dark glow behind them so no frame hides them.
     * Outside it the theme's colors stand (applyTheme and render set them).
     */
    private void applyOverlayInk() {
        if (deck == null) return;
        boolean over = layoutMode.overlaysControls();
        int ink = VideoLayout.overlayInk(layoutMode, theme.ink), muted = VideoLayout.overlayMuted(layoutMode, theme.inkMuted);
        TextView[] texts = { elapsed, remaining, title, artistLine, albumLine, chapterLine, qualityLine, status, speedButton, targetLabel };
        for (TextView t : texts) {
            if (t == null) continue;
            if (over) {
                t.setTextColor(t == title || t == speedButton ? ink : muted);
                t.setShadowLayer(dp(3), 0, dp(1), 0xcc000000);
            } else t.setShadowLayer(0, 0, 0, 0);
        }
        ImageButton[] icons = { prev, next, leftEdge, rightEdge, queueButton, lyricsButton, textButton, shuffleButton, moreButton, repeatButton, outputButton, close, padToggle };
        if (over) for (ImageButton b : icons) if (b != null) b.setImageTintList(ColorStateList.valueOf(ink));
        if (over && targetIcon != null) { targetIcon.setImageTintList(ColorStateList.valueOf(muted)); targetCaret.setImageTintList(ColorStateList.valueOf(muted)); }
        if (over && leftEdgeNumber != null) { leftEdgeNumber.setTextColor(ink); rightEdgeNumber.setTextColor(ink); }
        // A soft dark glow (no pill) behind the lone icons, so they read over any frame.
        android.graphics.drawable.Drawable glow = over ? glow() : null;
        close.setBackground(glow);
        if (fullscreenButton != null) fullscreenButton.setBackground(glow());
        syncErrorInset();
    }

    private final View.OnLayoutChangeListener errInset = (v, l, t, r, b, ol, ot, or, ob) -> syncErrorInset();

    private android.graphics.drawable.Drawable glow() {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setGradientType(GradientDrawable.RADIAL_GRADIENT);
        g.setGradientRadius(dp(30));
        g.setColors(new int[] { 0x80000000, 0x40000000, 0x00000000 });
        return g;
    }

    /** The error overlay's message and Try again stay clear of the deck laid over the bottom of the stage. */
    private void syncErrorInset() {
        int inset = VideoLayout.errorBottomInset(layoutMode, deck.getHeight());
        if (videoError.getPaddingBottom() != inset) videoError.setPadding(0, 0, 0, inset);
    }

    /** The fade behind the overlaid deck and top bar, in the page's colors (again on a theme or uiMode change). */
    private void restyleOverlay() {
        boolean over = layoutMode.overlaysControls();
        // A dark scrim over the picture whatever the theme: the ink over it is light (applyOverlayInk).
        int fade = 0xd8000000;
        deck.setBackground(over ? new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0x00000000, fade, fade }) : null);
        deck.setPadding(0, over ? dp(24) : 0, 0, 0);
        topBar.setBackground(over ? new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { fade, 0x00000000 }) : null);
    }

    private boolean deckFitted = true;

    /** Fullscreen: the lines under the title and the status give way; the seek bar, title, transport and icons stay. */
    private void compactDeck() {
        for (TextView v : new TextView[] { artistLine, albumLine, chapterLine, qualityLine, status }) v.setVisibility(View.GONE);
        // The deck's own height is what it pulls back out of the stage: keep it exact after any change.
        deck.removeOnLayoutChangeListener(deckFit);
        deck.removeOnLayoutChangeListener(errInset);
        deck.addOnLayoutChangeListener(errInset);
        deck.addOnLayoutChangeListener(deckFit);
        LinearLayout.LayoutParams dlp = (LinearLayout.LayoutParams) deck.getLayoutParams();
        if (deck.getHeight() > 0 && dlp.topMargin != -deck.getHeight()) deckFit.onLayoutChange(deck, 0, 0, 0, 0, 0, 0, 0, 0);
    }

    /** The column was laid out in a new size while the controls overlay the picture: the player's height follows it. */
    private final View.OnLayoutChangeListener colFit = (v, l, t, r, b, ol, ot, or, ob) -> {
        if (!layoutMode.overlaysControls()) return;
        LinearLayout.LayoutParams plp = (LinearLayout.LayoutParams) player.getLayoutParams();
        int whole = VideoLayout.overlaidPlayerHeight(col.getHeight(), col.getPaddingTop(), col.getPaddingBottom());
        if (whole > 0 && (plp.height != whole || plp.weight != 0)) {
            plp.height = whole;
            plp.weight = 0;
            main.post(() -> player.setLayoutParams(plp));
        }
    };

    private final View.OnLayoutChangeListener deckFit = (v, l, t, r, b, ol, ot, or, ob) -> {
        if (!layoutMode.overlaysControls() || deck.getHeight() <= 0) return;
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) deck.getLayoutParams();
        if (lp.topMargin == -deck.getHeight()) { revealDeck(); return; }
        lp.topMargin = -deck.getHeight();
        main.post(() -> { deck.setLayoutParams(lp); revealDeck(); });
    };

    /** The deck is where it belongs: show it (it was held at alpha 0 until its first fit). */
    private void revealDeck() {
        if (deckFitted) return;
        deckFitted = true;
        if (overlayShown) deck.setAlpha(1f);
    }

    /** The corner button: only over a picture that is (or is about to be) there, in the window it is useful in. */
    private void syncFullscreenButton(VideoStage.State vs) {
        boolean show = VideoLayout.showsFullscreenButton(layoutMode, fullscreenFlag, vs, stage == Stage.ART);
        fullscreenButton.setVisibility(show ? View.VISIBLE : View.GONE);
        boolean out = layoutMode == VideoLayout.Mode.LANDSCAPE_FULL;
        fullscreenButton.setImageResource(out ? R.drawable.daylight_np_fullscreen_exit : R.drawable.daylight_np_fullscreen);
        fullscreenButton.setContentDescription(out ? "Exit fullscreen" : "Fullscreen");
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) fullscreenButton.getLayoutParams();
        int gravity = out ? Gravity.TOP | Gravity.END : Gravity.BOTTOM | Gravity.END;
        int top = out ? dp(56) : 0;
        if (lp.gravity != gravity || lp.topMargin != top) {
            lp.gravity = gravity;
            lp.topMargin = top;
            fullscreenButton.setLayoutParams(lp);
        }
    }

    private void toggleFullscreen() {
        int[] size = videoSize();
        VideoLayout.Toggle t = VideoLayout.toggle(isLandscape(), fullscreenFlag, size[0], size[1]);
        note("player.fullscreen", "action", t.name().toLowerCase(Locale.ROOT));
        switch (t) {
            case ENTER_LANDSCAPE:
                fullscreenFlag = true;
                orientationAsked = VideoLayout.Request.LANDSCAPE;
                setRequestedOrientation(FullscreenOrientation.onEnter(size[0], size[1]) == FullscreenOrientation.Lock.SENSOR_LANDSCAPE
                        ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                break;
            case EXIT_LANDSCAPE:
                fullscreenFlag = false;
                orientationAsked = VideoLayout.Request.PORTRAIT;
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
                break;
            case ENTER_PORTRAIT_FULL: fullscreenFlag = true; break;
            default: fullscreenFlag = false;
        }
        applyLayout();
    }

    /** The video is gone: the landscape lock goes with it (a request is set a moment ago never; here it is long held). */
    private void endFullscreenRequest() {
        fullscreenFlag = false;
        if (orientationAsked == VideoLayout.Request.LANDSCAPE) {
            orientationAsked = VideoLayout.Request.NONE;
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    /** The system bars out of the way while the picture has the window, back when it does not. */
    @SuppressWarnings("deprecation")
    private void hideSystemBars(boolean on) {
        Window w = getWindow();
        // The cutout mode stays DEFAULT: in landscape the system letterboxes the notch or camera hole, so the
        // overlaid controls and the seek bar never sit under it (no cutout insets are read).
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController ic = w.getInsetsController();
            if (ic == null) return;
            if (on) {
                ic.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                ic.hide(android.view.WindowInsets.Type.systemBars());
            } else {
                ic.show(android.view.WindowInsets.Type.systemBars());
            }
        } else {
            View decor = w.getDecorView();
            int hide = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(on ? flags | hide : flags & ~hide);
        }
    }

    /** The overlaid controls: shown at once (a pause, a tap), hidden by themselves 3 s after the last touch while playing. */
    private void setOverlayShown(boolean on) {
        overlayShown = on;
        for (View v : new View[] { deck, topBar, fullscreenButton }) {
            v.animate().cancel();
            if (on) {
                v.setVisibility(v == fullscreenButton ? (videoStage.state() == VideoStage.State.HIDDEN ? View.GONE : View.VISIBLE) : View.VISIBLE);
                v.animate().alpha(1f).setDuration(160).start();
            } else {
                v.animate().alpha(0f).setDuration(200).withEndAction(() -> { if (!overlayShown) v.setVisibility(View.INVISIBLE); }).start();
            }
        }
        if (!on) main.removeCallbacks(hideOverlay);
        hidePosted = false;
        note("player.video-controls", "shown", on);
    }

    private boolean touchExploring() {
        android.view.accessibility.AccessibilityManager am = (android.view.accessibility.AccessibilityManager) getSystemService(Context.ACCESSIBILITY_SERVICE);
        return am != null && am.isTouchExplorationEnabled();
    }

    private void armAutoHide(boolean reset) {
        if (reset) { main.removeCallbacks(hideOverlay); hidePosted = false; }
        if (hidePosted || !overlayShown || !VideoLayout.autoHides(layoutMode, active(controller), touchExploring(), touching)) return;
        hidePosted = true;
        main.postDelayed(hideOverlay, VideoLayout.AUTO_HIDE_MS);
    }

    /** Called every render: a pause brings the controls back and keeps them; playing arms the hide. */
    private void syncOverlay() {
        if (!layoutMode.overlaysControls()) return;
        boolean playing = active(controller);
        if (!playing) {
            main.removeCallbacks(hideOverlay);
            hidePosted = false;
            if (!overlayShown) setOverlayShown(true);
        } else {
            armAutoHide(false);
        }
    }

    /** The screen stays awake while a video plays in view (in front or in the small window), and sleeps otherwise. */
    private void updateKeepScreenOn() {
        boolean inView = started && (resumedNow || inPip);
        boolean playing = active(controller);
        boolean video = VideoLifecycle.keepsScreenOn(playing, filmShown(), inView);
        // The text in view and playing, and a minute after a pause (ReadingLifecycle; spec 5.10): one decision with the video's.
        // A talk's picture (docked or fullscreen) is a reading stage: never the video rule (spec 7.1).
        boolean textInView = (stage == Stage.TEXT || watchingTalk()) && started && resumedNow && !inPip;
        boolean on = ReadingLifecycle.screenOn(video, textInView, playing, pausedAtMs, SystemClock.elapsedRealtime());
        if (screenOnSet != null && screenOnSet == on) return;
        screenOnSet = on;
        if (on) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private boolean pipAllowed() {
        return PipParams.allowed(android.os.Build.VERSION.SDK_INT, getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_PICTURE_IN_PICTURE));
    }

    private String videoBackground() { return VideoLifecycle.setting(getSharedPreferences(CrossfadeEngine.PREFS, MODE_PRIVATE).getString(VIDEO_BACKGROUND_KEY, "")); }

    /** The home screen button, recents or a swipe up while a video plays: float it, pause it, or let the sound go on. */
    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        VideoLifecycle.Leave what = VideoLifecycle.onLeave(videoBackground(), active(controller), filmShown(), pipAllowed());
        note("player.leave", "does", what.name().toLowerCase(Locale.ROOT));
        if (what == VideoLifecycle.Leave.PAUSE && can(Player.COMMAND_PLAY_PAUSE)) controller.pause();
        else if (what == VideoLifecycle.Leave.PIP && !isInPictureInPictureModeSafe()) enterPip();
    }

    private void enterPip() {
        if (android.os.Build.VERSION.SDK_INT < 26) return;
        if (stage != Stage.ART) setStage(Stage.ART);
        if (padShown) showPad(false);
        try {
            if (!enterPictureInPictureMode(pipParams())) Log.i(TAG, "now playing: picture-in-picture refused");
        } catch (RuntimeException refused) {
            Log.w(TAG, "now playing: picture-in-picture failed: " + refused.getClass().getSimpleName());
        }
    }

    @Override public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        inPip = isInPictureInPictureMode;
        note("player.pip", "in", inPip);
        if (inPip) {
            // Android 12's auto-enter does not pass through enterPip(): whichever way it was entered, the window shows the picture.
            net.kckern.daylight.shellkit.BottomSheet.dismissAll(this);
            if (padShown) showPad(false);
            if (stage != Stage.ART) setStage(Stage.ART);
        }
        applyLayout();
        render();
    }

    /** What the PiP window's play/pause sends: handled by the receiver registered while this screen is started (not exported). */
    private static final String ACTION_PIP = "net.kckern.daylight.cap.mediaservice.shell.PIP_PLAY_PAUSE";

    private final android.content.BroadcastReceiver pipReceiver = new android.content.BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null || !ACTION_PIP.equals(intent.getAction())) return;
            // Before Android 13 this receiver is exported: only the window's own action (it carries this process's token) counts.
            if (!PipToken.accepts(PipToken.current(), intent.getStringExtra(PipToken.EXTRA))) return;
            MediaController c = controller;
            if (c == null || !c.isConnected()) return;
            try {
                if (active(c)) c.pause();
                else { if (c.getPlaybackState() == Player.STATE_IDLE) c.prepare(); c.play(); }
                note("player.pip-action");
            } catch (RuntimeException ignored) { /* the window's button does nothing this time */ }
        }
    };
    private boolean pipReceiverOn;

    private void registerPipReceiver() {
        if (pipReceiverOn || android.os.Build.VERSION.SDK_INT < 26) return;
        android.content.IntentFilter f = new android.content.IntentFilter(ACTION_PIP);
        if (android.os.Build.VERSION.SDK_INT >= 33) registerReceiver(pipReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(pipReceiver, f);
        pipReceiverOn = true;
    }

    private void unregisterPipReceiver() {
        if (!pipReceiverOn) return;
        pipReceiverOn = false;
        try { unregisterReceiver(pipReceiver); } catch (RuntimeException gone) { /* already */ }
    }

    private boolean pipArmedNow() {
        return PipParams.autoEnterArmed(videoBackground(), active(controller), filmShown(),
                stage == Stage.ART, padShown, pipAllowed(), android.os.Build.VERSION.SDK_INT);
    }

    private android.app.PictureInPictureParams pipParams() {
        int[] size = videoSize();
        MediaController c = controller;
        float par = c == null ? 1f : c.getVideoSize().pixelWidthHeightRatio;
        int[] r = PipParams.ratio(size[0], size[1], par);
        boolean playing = active(c);
        android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder()
                .setAspectRatio(new android.util.Rational(r[0], r[1]));
        List<android.app.RemoteAction> actions = new ArrayList<>();
        try {
            // A broadcast to this screen's own receiver (alive while it is in the window): no service to start in time.
            android.app.PendingIntent pi = android.app.PendingIntent.getBroadcast(this, 41,
                    new Intent(ACTION_PIP).setPackage(getPackageName()).putExtra(PipToken.EXTRA, PipToken.current()),
                    android.app.PendingIntent.FLAG_IMMUTABLE | android.app.PendingIntent.FLAG_UPDATE_CURRENT);
            String label = PipParams.actionLabel(playing);
            actions.add(new android.app.RemoteAction(android.graphics.drawable.Icon.createWithResource(this,
                    playing ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play), label, label, pi));
        } catch (RuntimeException none) { /* the window still shows the picture */ }
        b.setActions(actions);
        if (android.os.Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(pipArmedNow());
        return b.build();
    }

    private boolean pipArmed;

    /**
     * Keeps the window's shape, its play/pause and Android 12's auto-enter in step with the player.
     * Fresh params go out whenever the arming changes, so a video that stopped (or a stage or D-pad
     * that would be the window) never leaves auto-enter armed.
     */
    private void updatePipParams() {
        if (android.os.Build.VERSION.SDK_INT < 26 || !pipAllowed()) return;
        boolean video = filmShown();
        boolean armed = pipArmedNow();
        if (!video && !inPip && !armed && !pipArmed) return;
        int[] size = videoSize();
        String key = size[0] + "x" + size[1] + "|" + active(controller) + "|" + armed + "|" + video;
        if (key.equals(pipKey)) return;
        pipKey = key;
        pipArmed = armed;
        try { setPictureInPictureParams(pipParams()); } catch (RuntimeException ignored) { /* the next render tries again */ }
    }

    private boolean can(int command) {
        return controller != null && controller.isConnected() && controller.isCommandAvailable(command);
    }

    // ── what it shows ────────────────────────────────────────────────────────

    /**
     * Long items (talks, courses, films, a share) seek; music shuffles. The same rule as the
     * phone's session and the car (CarControls.longForm: from a household list, or 20 minutes
     * or more), so this screen and the notification agree. A screen's item with no length
     * (a live stream, a share still being fetched) counts as long.
     */
    private boolean longForm() {
        MediaController c = controller;
        if (c == null || c.getMediaItemCount() == 0) return false;
        long d = c.getDuration();
        if (remote() && d == C.TIME_UNSET) return true;
        // A video is never long-form audio: it is the third kind (see kind()). Home's text kind
        // decides before the list and length rule, as the session does (a hymn is music).
        MediaItem item = c.getCurrentMediaItem();
        return CarControls.longForm(isVideo(), NodeItems.textKind(item), NodeItems.listId(item), d);
    }

    /** Whether the item playing is a video (the payload's flag, never its length). */
    private boolean isVideo() {
        MediaController c = controller;
        return c != null && c.getMediaItemCount() > 0 && NodeItems.isVideo(c.getCurrentMediaItem());
    }

    /** "video", "spoken" or "music": what the controls and the keep row follow. */
    private String kind() { return MediaKind.kindOf(isVideo(), longForm()); }

    /**
     * Next for a long item on this phone: the session withholds track skips there (a car's
     * skip becomes a 10 s jump), and offers the next item as its NEXT_TRACK command.
     */
    private boolean nextByCommand() {
        return !remote() && longForm() && controller != null && !can(Player.COMMAND_SEEK_TO_NEXT)
                && controller.isSessionCommandAvailable(new SessionCommand(CarControls.NEXT_ACTION, Bundle.EMPTY));
    }

    private boolean canSkipNext() {
        MediaController c = controller;
        return c != null && c.getMediaItemCount() > 0
                && (can(Player.COMMAND_SEEK_TO_NEXT) || (nextByCommand() && c.hasNextMediaItem()));
    }

    private void skipNext() {
        if (controller == null) return;
        if (chapterSkip(true)) return;
        if (nextByCommand()) controller.sendCustomCommand(new SessionCommand(CarControls.NEXT_ACTION, Bundle.EMPTY), Bundle.EMPTY);
        else controller.seekToNext();
    }

    // ── a shared video (the share sheet's hand-off) ──────────────────────────────

    /** The run of the share this screen was opened for; null when none. */
    private ShareRun share;
    private final Runnable sharePoll = this::pollShare;
    private boolean shareAsked;
    private String shareMoveName = "";

    private static final String SAVED_SHARE = "share.";

    private static void stripShare(Intent intent) {
        if (intent == null) return;
        for (String name : new String[] { ShareHandoff.EXTRA_SHARE_JOB, ShareHandoff.EXTRA_SHARE_TARGET, ShareHandoff.EXTRA_SHARE_TITLE,
                ShareHandoff.EXTRA_SHARE_ART, ShareHandoff.EXTRA_SHARE_CHANNEL, ShareHandoff.EXTRA_SHARE_DURATION_SEC,
                ShareHandoff.EXTRA_SHARE_CONTENT_ID }) intent.removeExtra(name);
    }

    /**
     * The share sheet's hand-off, once: the extras are checked (ShareStart), removed so a
     * reopen does not redo it, and the Starting frame, with the video's own title and cover,
     * is up at once. False when the intent carries no share (or a forged one).
     */
    private boolean takeShare(Intent intent) {
        if (intent == null || !intent.hasExtra(ShareHandoff.EXTRA_SHARE_JOB)) return false;
        ShareStart s = ShareStart.of(intent.getStringExtra(ShareHandoff.EXTRA_SHARE_JOB), intent.getStringExtra(ShareHandoff.EXTRA_SHARE_TARGET),
                intent.getStringExtra(ShareHandoff.EXTRA_SHARE_TITLE), intent.getStringExtra(ShareHandoff.EXTRA_SHARE_ART),
                intent.getStringExtra(ShareHandoff.EXTRA_SHARE_CHANNEL), intent.getIntExtra(ShareHandoff.EXTRA_SHARE_DURATION_SEC, 0),
                intent.getStringExtra(ShareHandoff.EXTRA_SHARE_CONTENT_ID));
        stripShare(intent);
        if (s == null) {
            note("share.refused");
            return false;
        }
        note("share.taken", "to", s.onThisPhone() ? "phone" : "screen", "contentId", s.canonicalId);
        beginShare(s);
        return true;
    }

    private void beginShare(ShareStart s) {
        // What this phone knows of its share goes to the screen's own view of it: the cover and "channel · Provider".
        if (!s.onThisPhone()) ScreenShareHint.put(s.contentId(), s.art, s.channel);
        if (!s.onThisPhone()) shareIntent.ask(true);
        main.removeCallbacks(sharePoll);
        shareAsked = false;
        // A play of the previous share still waiting for the controller must not start under this one.
        playId = ShareRun.supersede(playId);
        if (playId == null) { playVideo = false; playAt = -1; playPaused = false; }
        long now = SystemClock.elapsedRealtime();
        share = new ShareRun(s, now);
        if (!s.target.equals(target)) switchTo(s.target, nameOf(s.target), null);
        showShareStart(now);
        pollShare();
    }

    /** The Starting frame for the share as it stands: the video's face, the live line, never the previous item. */
    private void showShareStart(long now) {
        ShareRun run = share;
        if (run == null) return;
        Starting s = Starting.share(target, now, run.mediaId(), run.title(), run.channel(), run.art());
        s.shareMatch = run.match();
        s.previousFromNote(NowPlayingNote.forTarget(target));
        s.live(run.line(targetName));
        failedStart = null;
        starting = s;
        frame = null;
        NowPlayingNote.starting(target, targetName, s.title, s.subtitle, s.art, now, run.mediaId(), s.line(now, ""));
        render();
    }

    private void pollShare() {
        final ShareRun run = share;
        if (run == null || !run.polling() || !started || shareAsked || io == null) return;
        final String job = run.jobId();
        // Read on the main thread: heldContentId() asks the MediaController, which throws off it (every playlist poll
        // threw "wrong thread" on the io thread, read as "Can't reach home", and the hand-off gave up).
        final String held = run.isPlaylist() ? heldContentId() : "";
        // A playlist is followed by the item the screen's session says it is on (currentItem.share.playlist.index) and the
        // video's own id it shows; the legacy id goes too, for an older payload.
        ShareRef heldShare = run.isPlaylist() ? heldShare() : null;
        final int heldIndex = heldShare != null && run.jobId().equals(heldShare.playlistId) ? heldShare.index : -1;
        final String shownId = heldIndex >= 0 && !held.startsWith("share:") ? held : "";
        shareAsked = true;
        io.execute(() -> {
            JSONObject reply = null;
            try { reply = new JSONObject(media.shareStatus(job, held, heldIndex, shownId, 6000)); }
            catch (Exception unreachable) { Log.w(TAG, "share status " + job + ": " + unreachable); /* the run counts it */ }
            if (reply != null && !"ok".equals(reply.optString("result", ""))) Log.w(TAG, "share status " + job + ": " + reply.optString("result", "?"));
            final JSONObject answer = reply;
            main.post(() -> onShareReply(run, job, answer));
        });
    }

    private void onShareReply(ShareRun run, String job, JSONObject reply) {
        shareAsked = false;
        if (share != run || !run.jobId().equals(job) || !started) return;
        ShareRun.Step step = run.onReply(reply, SystemClock.elapsedRealtime(), heldContentId());
        ShareUnavailable.note(reply);
        // What the status knew of the video (a title, a cover) fills a frame that lacked it.
        Starting s = starting;
        // The status may name the share's own id: the frame lands on the screen's video under it from now on.
        if (s != null && s.isShare()) s.shareMatch = run.match();
        if (s != null && s.isShare() && !s.shareFailed()) {
            if (!run.title().equals(s.title) || (s.art.isEmpty() && !run.art().isEmpty())) showShareStart(s.askedAt);
            s = starting;
            if (s != null) s.live(run.liveWords(targetName));
        }
        switch (step.act) {
            case PLAY_HERE:
                note("share.play-here", "state", run.state().kind.name());
                refreshShareNote();
                playId = run.mediaId();
                playShuffle = false;
                playVideo = false;
                playAt = -1;
                playPaused = false;
                playPending();
                break;
            case SCREEN_PLAYING:
                note("share.screen-handed");
                run.onScreenHandOver();
                if (starting != null && starting.isShare()) starting = null;
                NowPlayingNote.abandonStart(target, run.mediaId());
                break;
            case FAILED:
                note("share.failed", "code", run.failureCode());
                showShareFailure(run.failureWords(targetName), run.actions());
                break;
            default:
                refreshShareNote();
        }
        // Said once on ready and once on a failure, never on progress.
        String said = run.takeAnnouncement(targetName);
        if (!said.isEmpty() && root != null) root.announceForAccessibility(said);
        render();
        if (step.delayMs >= 0 && run.polling()) main.postDelayed(sharePoll, step.delayMs);
    }

    /** The content id the controller's player holds now ("" for none): a video already in it is never played again. */
    private String heldContentId() {
        MediaController c = controller;
        MediaItem item = c == null || !c.isConnected() || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        return item == null ? "" : item.mediaId;
    }

    private void refreshShareNote() {
        Starting s = starting;
        if (share == null || s == null || !s.isShare() || s.shareFailed()) return;
        NowPlayingNote.starting(target, targetName, s.title, s.subtitle, s.art, SystemClock.elapsedRealtime(), share.mediaId(), s.line(0, ""));
    }

    /** The share cannot go on: the frame keeps the video and says why, with the ways on; the bar is not left "Starting…". */
    private void showShareFailure(String words, ShareWords.Actions actions) {
        ShareRun run = share;
        if (run == null) return;
        if (starting == null || !starting.isShare()) {
            Starting s = Starting.share(target, SystemClock.elapsedRealtime(), run.mediaId(), run.title(), run.channel(), run.art());
            s.shareMatch = run.match();
            starting = s;
            frame = null;
        }
        starting.shareFailed(words, actions);
        startShownFor = "";
        NowPlayingNote.abandonStart(target, run.mediaId());
    }

    private void showShareFailureRows(Starting s) {
        startList.addView(startHeading(s.shareWords()));
        ShareWords.Actions actions = s.shareActions();
        if (actions == ShareWords.Actions.RETRY_OR_MOVE) {
            startList.addView(startRow(0, "Try again", s.title, "share.retry", () -> retryShare(null), s.art));
            startList.addView(startRow(R.drawable.daylight_np_cast, "Play on another", "Pick this phone or a screen", "share.move", this::openTargets, null));
        } else if (actions == ShareWords.Actions.CHECK_AGAIN) {
            startList.addView(startRow(0, "Check again", s.title, "share.check", this::checkShareAgain, s.art));
        } else {
            startList.addView(startHeading(ShareWords.SHARE_AGAIN));
        }
    }

    /** Home was silent or the fetch slow: ask again, with fresh budgets (no retry call). */
    private void checkShareAgain() {
        if (share == null) return;
        share.checkAgain(SystemClock.elapsedRealtime());
        note("share.check-again");
        startShownFor = "";
        showShareStart(SystemClock.elapsedRealtime());
        pollShare();
    }

    /**
     * Try the share again: on its own target ({@code to} null) or another ("phone" or a screen).
     * A failed job answers a new job (poll that one); a live job is reused. Words for every refusal.
     */
    private void retryShare(String to) {
        final ShareRun run = share;
        if (run == null || io == null) return;
        final String job = run.jobId();
        note("share.retry", "move", to != null);
        if (starting != null && starting.isShare()) {
            starting.shareRetrying();
            starting.live("Trying again…");
            startShownFor = "";
        }
        render();
        io.execute(() -> {
            JSONObject reply;
            try { reply = new JSONObject(media.shareRetry(job, to, 8000)); }
            catch (Exception unreachable) { reply = null; }
            final JSONObject answer = reply;
            main.post(() -> onRetryReply(run, answer));
        });
    }

    private void onRetryReply(ShareRun run, JSONObject reply) {
        if (share != run) return;
        String result = reply == null || !reply.optBoolean("ok", false) ? ShareWords.UNREACHABLE : reply.optString("result", "error");
        // A reply with no target keeps the run's own.
        String newTarget = reply == null ? null : ShareStart.targetOr(reply.optString("target", ""), run.target());
        String newJob = reply == null ? "" : reply.optString("jobId", "");
        if ("ok".equals(result) && newJob.matches("s[0-9a-f]{12}") && newTarget != null) {
            long now = SystemClock.elapsedRealtime();
            String was = target;
            run.retried(newJob, newTarget, now, reply.optBoolean("reused", false));
            if (!newTarget.equals(was)) {
                String name = !shareMoveName.isEmpty() ? shareMoveName : nameOf(newTarget);
                switchTo(newTarget, name, null);
            }
            shareMoveName = "";
            showShareStart(now);
            if (started) pollShare();
            return;
        }
        shareMoveName = "";
        boolean stale = "gone".equals(result);
        if ("unsupported".equals(result)) ShareWords.noteRetryUnsupported();
        // No retry route (this server): just the frame and where to go from here; never actions that answer "Can't retry from here".
        String words = "unsupported".equals(result) ? ShareWords.SHARE_AGAIN : ShareWords.retryProblem(result);
        showShareFailure(words, stale || !ShareWords.retryKeepsMove(result) ? ShareWords.Actions.NONE : ShareWords.Actions.RETRY_OR_MOVE);
        render();
        if (ShareWords.retryOpensPicker(result)) openTargets();
    }

    /** Leaving: stop asking and take the bar's "Starting…" away. The share goes on where it is, and is not cancelled. */
    private void pauseShare() {
        main.removeCallbacks(sharePoll);
        shareAsked = false;
        // The bar's "Starting…" goes whenever the share has not landed (also a play asked for but never made).
        Starting s = starting;
        if (share != null && s != null && s.isShare() && !s.shareFailed() && share.onStop()) NowPlayingNote.abandonStart(target, share.mediaId());
    }

    /** Back: ask again at once, with a fresh error streak, and put the bar's line back. */
    private void resumeShare() {
        if (share == null) return;
        // A play that was asked for while the controller was not there never happened: ask again.
        share.replayHere();
        if (!share.polling()) return;
        share.returned();
        if (starting != null && starting.isShare() && !starting.shareFailed()) refreshShareNote();
        pollShare();
    }

    private void saveShare(Bundle out) {
        // Only a share still on its way is saved: a landed, handed-over or failed one is not replayed by a recreation.
        // (A failed share's frame is not restored: its bar entry is already gone and the person can share again.)
        if (share == null || !share.savable()) return;
        out.putString(SAVED_SHARE + "job", share.jobId());
        out.putString(SAVED_SHARE + "target", share.onThisPhone() ? "phone" : share.target());
        out.putString(SAVED_SHARE + "title", share.savedTitle());
        out.putString(SAVED_SHARE + "art", share.art());
        out.putString(SAVED_SHARE + "channel", share.channel());
        out.putString(SAVED_SHARE + "contentId", share.canonicalId());
    }

    private void restoreShare(Bundle saved) {
        ShareStart s = ShareStart.of(saved.getString(SAVED_SHARE + "job"), saved.getString(SAVED_SHARE + "target"),
                saved.getString(SAVED_SHARE + "title"), saved.getString(SAVED_SHARE + "art"), saved.getString(SAVED_SHARE + "channel"), 0,
                saved.getString(SAVED_SHARE + "contentId"));
        if (s == null || !s.target.equals(target)) return;
        share = ShareRun.restore(s, SystemClock.elapsedRealtime());
        if (starting == null || !starting.isShare()) showShareStart(SystemClock.elapsedRealtime());
        else { starting.shareMatch = share.match(); starting.live(share.line(targetName)); }
    }

    /** Shows what an opening intent says was just tapped, from the first frame (see Starting). */
    private void takeStarting(Intent intent) {
        Starting s = Starting.from(intent, target, SystemClock.elapsedRealtime());
        if (s == null) return;
        // No previous item from the tapping screen: the bar's entry, before this start replaces it.
        if (!intent.hasExtra(Starting.EXTRA_PREVIOUS)) s.previousFromNote(NowPlayingNote.forTarget(s.target));
        // The mini player switches to the tapped item at once too, never the previous one (NowPlayingNote holds it).
        // A start that asks first (a speaker widget) is noted only once it is sent (startUnlessBusy).
        if (!(remote() && intent.getBooleanExtra(Starting.EXTRA_ASK_IF_BUSY, false)))
            NowPlayingNote.starting(s.target, targetName, s.title, s.subtitle, s.art, s.askedAt, s.mediaId);
        boolean play = intent.getBooleanExtra(Starting.EXTRA_PLAY, false);
        boolean shuffle = intent.getBooleanExtra(Starting.EXTRA_SHUFFLE, false);
        // A verse or paragraph from search: the text opens there once it comes (openAtSearchBlock).
        searchBlock = Starting.block(intent.hasExtra(Starting.EXTRA_BLOCK), intent.getIntExtra(Starting.EXTRA_BLOCK, -1));
        searchBlockFor = searchBlock < 0 ? "" : TextIds.leafCanonical(s.tappedId());
        // The hit's item already up with its text: no new text answer will arm it, so it is armed now.
        boolean upNow = searchBlock >= 0 && !textStage.id().isEmpty() && TextIds.leafCanonical(textStage.id()).equals(searchBlockFor);
        searchBlockShown = TextStage.Rules.searchBlockNow(upNow, textStage.hasText());
        searchBlockSeen = upNow;
        s.video = Starting.playsAsVideo(intent.getBooleanExtra(Starting.EXTRA_VIDEO, false), shuffle);
        frame = null;
        if (play && remote()) {
            // Play on a screen: the load is sent from here, and this screen shows it starting there.
            String[] load = Starting.screenLoad(s.mediaId);
            if (load != null && "queue".equals(load[0]) && intent.getBooleanExtra(Starting.EXTRA_ASK_IF_BUSY, false)) {
                note("player.starting", "how", "screen-if-free");
                startUnlessBusy(load[1], shuffle, s.title, s.art, s.longForm);
                return;
            }
            if (load != null) {
                note("player.starting", "how", "screen");
                startOnScreen(load[0], load[1], shuffle, s.title, s.art, s.longForm);
                return;
            }
        }
        // One budget for the whole start (PlayBudget): a payload still starting has longer.
        s.giveUpMs = PlayBudget.giveUpMs(PayloadReady.now(PayloadMedia.PORT).ready());
        starting = s;
        note("player.starting", "how", play ? "here" : "opened");
        main.postDelayed(this::render, Starting.SLOW_MS + 50);
        main.postDelayed(this::render, s.giveUpMs + 50);
        if (play && !s.mediaId.isEmpty() && !remote()) {
            playId = s.mediaId;
            playShuffle = shuffle;
            // Continue watching's resume and Play from the start: the flag and the place come with the tap.
            playVideo = Starting.playsAsVideo(intent.getBooleanExtra(Starting.EXTRA_VIDEO, false), shuffle);
            playAt = Starting.playAt(intent.hasExtra(Starting.EXTRA_AT), intent.getLongExtra(Starting.EXTRA_AT, -1));
            playPaused = false;
            playPending();
        }
        render();
    }

    /**
     * Starts what this screen was opened to play, on its own controller, once (H3: no
     * second screen over this one). Waits for the controller when it is not connected yet.
     */
    private void playPending() {
        MediaController c = controller;
        if (playId == null || remote() || c == null || !c.isConnected()) return;
        String id = playId;
        boolean shuffle = playShuffle;
        boolean video = playVideo;
        long at = playAt;
        boolean paused = playPaused;
        playId = null;
        playVideo = false;
        playAt = -1;
        playPaused = false;
        // What the player holds before this screen's own request is, by definition, the previous item.
        if (starting != null) {
            MediaItem held = c.getCurrentMediaItem();
            starting.notePrevious(held == null || isRequest(held.mediaId) ? "" : held.mediaId, starting.askedAt);
        }
        // The shared video goes to the player now: its run is done (a recreation does not replay it).
        if (share != null) share.onPlayIssued(id);
        Log.i(TAG, "now playing: starting the tapped item here" + (shuffle ? ", shuffled" : ""));
        note("player.play-here", "shuffle", shuffle);
        if (at >= 0) c.setMediaItem(playRequest(id, shuffle, video), at);
        else c.setMediaItem(playRequest(id, shuffle, video));
        c.prepare();
        if (paused) c.pause();
        else c.play();
    }

    /**
     * Sends a start on a controller of its own, for a screen closed before its controller
     * connected: the tap is never dropped because the person went Back at once.
     */
    private void handOff(String id, boolean shuffle, boolean video, long at, boolean paused) {
        Log.i(TAG, "now playing closed before connecting: the start goes out anyway");
        try {
            Context app = getApplicationContext();
            ListenableFuture<MediaController> f = new MediaController.Builder(app,
                    new SessionToken(app, new ComponentName(app, DaylightMediaService.class))).buildAsync();
            f.addListener(() -> {
                try {
                    MediaController c = f.get();
                    if (at >= 0) c.setMediaItem(playRequest(id, shuffle, video), at);
                    else c.setMediaItem(playRequest(id, shuffle, video));
                    c.prepare();
                    if (paused) c.pause();
                    else c.play();
                    // The commands are sent; releasing the controller does not stop the session's player.
                    main.postDelayed(c::release, 2000);
                } catch (Exception failed) {
                    Log.w(TAG, "start hand-off failed: " + failed.getClass().getSimpleName());
                }
            }, main::post);
        } catch (RuntimeException failed) {
            Log.w(TAG, "start hand-off failed: " + failed.getClass().getSimpleName());
        }
    }

    /**
     * A play request for {@code mediaId}. A shuffled list is asked of home shuffled (the
     * session reads the flag), never by shuffling the queue that is there first.
     */
    static MediaItem playRequest(String mediaId, boolean shuffle) { return playRequest(mediaId, shuffle, false); }

    /** {@code video}: a Movies or Shows page's play, resolved as video (LibraryCallback.EXTRA_VIDEO); a video is never shuffled. */
    static MediaItem playRequest(String mediaId, boolean shuffle, boolean video) {
        MediaItem.Builder b = new MediaItem.Builder().setMediaId(mediaId);
        if (shuffle || video) {
            Bundle extras = new Bundle();
            if (shuffle && !video) extras.putBoolean(LibraryCallback.EXTRA_SHUFFLE, true);
            if (video) extras.putBoolean(LibraryCallback.EXTRA_VIDEO, true);
            b.setRequestMetadata(new MediaItem.RequestMetadata.Builder().setExtras(extras).build());
        }
        return b.build();
    }

    /** Connected after the change, playing, and long enough after the tap: playing is the only sign the start landed. */
    private boolean playingAWhile(MediaController c) {
        return starting != null && itemChangedAt < 0 && c.isPlaying() && SystemClock.elapsedRealtime() - starting.askedAt > 1500;
    }

    /**
     * Whether the player now holds what was tapped: its item changed after the tap, or its
     * title, album or artist is the tapped title (the same thing tapped again, or an item that
     * arrived before this screen connected). Something already playing before the tap stays
     * behind the starting item until then.
     */
    private boolean startedNow(MediaController c, MediaMetadata meta) {
        MediaItem current = c.getCurrentMediaItem();
        String currentId = current == null ? "" : current.mediaId;
        boolean request = current != null && isRequest(current.mediaId);
        boolean nameMatches = false;
        if (!starting.title.isEmpty()) {
            for (CharSequence m : new CharSequence[] { meta.title, meta.albumTitle, meta.artist, meta.displayTitle }) {
                if (m != null && m.toString().trim().equalsIgnoreCase(starting.title)) nameMatches = true;
            }
        }
        // Connected after the change with nothing to match by name (a playlist's first track): playing is enough,
        // unless it is still the item that played before the tap (Starting.landed).
        boolean playingAWhile = playingAWhile(c);
        return starting.landed(currentId, NodeItems.listId(current), request, itemChangedAt >= starting.askedAt,
                nameMatches, playingAWhile, starting.reloadedSinceAnswer(Math.max(connectedAt, itemChangedAt)), shareOf(current));
    }

    /**
     * Notes what the player held when the start was tapped (Starting.previous), when this
     * controller saw its current item before the tap: connected before it, with no change
     * since. A controller that connected after the tap does not know (Starting.notePrevious).
     */
    private void notePrevious(MediaController c) {
        if (starting == null || starting.previous != null || c == null || !c.isConnected()) return;
        MediaItem current = c.getCurrentMediaItem();
        starting.notePrevious(current == null || isRequest(current.mediaId) ? "" : current.mediaId,
                Math.max(connectedAt, itemChangedAt));
    }

    /** A media id of the tree ("c:plex:1", "p:plex:2|plex:1"), as a play request names it; a played item has a content id. */
    static boolean isRequest(String mediaId) {
        return mediaId != null && mediaId.length() > 2 && mediaId.charAt(1) == ':';
    }

    /** The speed a book will play at, as Now playing's long-form memory has it (per book, then the default). */
    private float startSpeed(Starting s) {
        SharedPreferences p = getSharedPreferences(LongFormPolicy.PREFS, MODE_PRIVATE);
        float fallback = p.getFloat(LongForm.DEFAULT_KEY, 1f);
        String byAlbum = LongForm.speedKey(null, s.title);
        if (!byAlbum.isEmpty()) fallback = p.getFloat("speed:" + byAlbum, fallback);
        String list = s.mediaId.startsWith("c:") ? contentOf(s.mediaId) : "";
        String byList = LongForm.speedKey(list, null);
        return LongForm.clampSpeed(byList.isEmpty() ? fallback : p.getFloat("speed:" + byList, fallback));
    }

    private void retryStarting() {
        Starting s = starting != null ? starting : failedStart;
        if (s == null || controller == null || s.mediaId.isEmpty()) return;
        failedStart = null;
        note("player.start-retry");
        starting = new Starting(s.target, s.mediaId, s.title, s.subtitle, s.art, SystemClock.elapsedRealtime());
        starting.giveUpMs = PlayBudget.giveUpMs(PayloadReady.now(PayloadMedia.PORT).ready());
        starting.longForm = s.longForm;
        starting.video = s.video;
        controller.setMediaItem(playRequest(s.mediaId, false, s.video));
        controller.prepare();
        controller.play();
        main.postDelayed(this::render, Starting.SLOW_MS + 50);
        main.postDelayed(this::render, starting.giveUpMs + 50);
        render();
    }

    /**
     * A share on a screen has not landed while the screen shows its own intro: the job must be ready and the
     * screen's position moving (ScreenShareLanding). Anything else lands as before.
     */
    private boolean screenShareMayLand(MediaController c, long nowMs) {
        if (starting == null || !starting.isShare() || share == null || share.onThisPhone() || !remote()) return true;
        // The share's landing is an intent (landed = the job ready and the screen's position moving): the Starting frame stays while it is open.
        shareIntent.report(ScreenShareLanding.landed(true, share.state().kind, Math.max(0, c.getCurrentPosition()), share.readyFor(nowMs)),
                nowMs, false, false, "");
        return !shareIntent.isOpen();
    }

    /** The new target reports an item: the Play on… switch has arrived. */
    private void reportTargetArrived(MediaController c, boolean hasItem, long nowMs) {
        if (c != null && hasItem) targetIntent.report(targetName, nowMs, false, false, "");
    }

    /**
     * Every caller renders through the guard: a render asked for from inside a render (a listener the render itself
     * set off, tickPosition) is posted, never run inline (RenderLoop). render -> tickPosition -> render used to
     * recurse until the stack overflowed.
     */
    private final RenderLoop renderLoop = new RenderLoop(new RenderLoop.Poster() {
        @Override public void post(Runnable r) { main.post(r); }
        @Override public void postDelayed(Runnable r, long ms) { main.postDelayed(r, ms); }
    }, this::renderNow);

    private void render() { renderLoop.render(); }

    private void renderNow() {
        MediaController c = controller;
        MediaMetadata meta = c == null ? MediaMetadata.EMPTY : c.getMediaMetadata();
        boolean hasItem = c != null && c.getMediaItemCount() > 0;
        long nowMs = SystemClock.elapsedRealtime();
        if (starting != null && !starting.target.equals(target)) starting = null;
        notePrevious(c);
        if (starting != null && hasItem && !starting.shareFailed() && startedNow(c, meta) && screenShareMayLand(c, nowMs)) {
            note("player.started", "ms", nowMs - starting.askedAt);
            // Where the tapped item starts (home's resume position): a text item far enough in opens with the resume line.
            landedId = c.getCurrentMediaItem() == null ? null : c.getCurrentMediaItem().mediaId;
            // Found only by "playing a while": the position is time played, not the start (no resume line).
            landedAtMs = TextStage.Rules.landedStartMs(Math.max(0, c.getCurrentPosition()), playingAWhile(c));
            // The shared video has landed: its run is done (no replay on a recreation, no more polling).
            if (starting.isShare() && share != null) { share.onLanded(); main.removeCallbacks(sharePoll); }
            starting = null;
        }
        if (starting != null && !starting.isShare() && c != null && c.getPlayerError() != null) starting.fail();
        if (starting != null && starting.phase(nowMs) == Starting.Phase.FAILED) {
            // Back to what is really there (the old item, a screen's start panel), with the failure said under it.
            note("player.start-failed", "ms", nowMs - starting.askedAt);
            failedStart = starting;
            starting = null;
            final Starting gone = failedStart;
            main.postDelayed(() -> { if (failedStart == gone) { failedStart = null; render(); } }, FAILED_LINE_MS);
        }
        if (failedStart != null && !failedStart.target.equals(target)) failedStart = null;
        final Starting begun = starting;
        startShown = started && begun != null;
        if (begun != null) {
            // The tapped item, from the first frame: its name, who by, its cover, and how starting is going.
            // Laid out exactly as the playing frame is (every line keeps its place), so nothing moves when it lands.
            // A book's frame is a book's from the first draw (StartFrame): title, the book line kept,
            // the author under it; speed and ±10 s in the row, no shuffle, repeat or lyrics.
            boolean book = begun.longForm;
            StartFrame sf = StartFrame.of(book, begun.title, begun.subtitle);
            placeByLine(sf.byBelow);
            title.setText(sf.title);
            title.setTextColor(begun.title.isEmpty() ? theme.inkMuted : theme.ink);
            show(artistLine, sf.by);
            show(albumLine, null);
            showStart(begun.shareFailed() ? "share-failed" : "");
            statusIsSleep = false;
            String line = begun.shareFailed() ? begun.shareWords() : begun.title.isEmpty() && begun.phase(nowMs) == Starting.Phase.STARTING ? ""
                    : begun.line(nowMs, remote() ? targetName : "");
            status.setTextColor(begun.shareFailed() ? theme.attention : theme.inkMuted);
            status.setText(line);
            status.setVisibility(line.isEmpty() ? View.INVISIBLE : View.VISIBLE);
            status.setContentDescription(line);
            // What still plays until the new item lands can be paused; nothing else acts on the old item.
            boolean playingOld = active(c);
            playPause.setImageResource(playingOld ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play);
            playPause.setContentDescription(playingOld ? "Pause" : "Starting");
            enable(playPause, playingOld);
            enable(prev, false);
            enable(next, false);
            for (View v : new View[] { shuffleButton, repeatButton, queueButton, lyricsButton, textButton, speedButton, leftEdgeBox, rightEdgeBox }) enable(v, false);
            textButton.setVisibility(View.GONE);
            leftEdgeBox.setVisibility(sf.jumps ? View.VISIBLE : View.INVISIBLE);
            rightEdgeBox.setVisibility(sf.jumps ? View.VISIBLE : View.INVISIBLE);
            shuffleButton.setVisibility(sf.controls.shuffle ? View.VISIBLE : View.GONE);
            speedButton.setVisibility(sf.controls.speed ? View.VISIBLE : View.GONE);
            if (sf.controls.speed) {
                float speed = startSpeed(begun);
                speedButton.setText(LongForm.speedLabel(speed));
                speedButton.setTextColor(Math.abs(speed - 1f) > 0.001f ? theme.primary : theme.ink);
            }
            repeatButton.setVisibility(sf.controls.repeat ? View.VISIBLE : View.GONE);
            lyricsButton.setVisibility(sf.controls.lyrics && begun.textKind.isEmpty() ? View.VISIBLE : View.GONE);
            // A tapped text item opens on its stage at once (spec 5.7: the row's header and Loading, never
            // the cover first, and the text stage stays up when it was already); anything else on the cover.
            if (!begun.textKind.isEmpty()) {
                String saved = getSharedPreferences(TextPrefs.PREFS, MODE_PRIVATE).getString(TextPrefs.stageKey(begun.textKind), null);
                Stage want = TextStage.Rules.onStart(begun.textKind, saved) == TextStage.Open.TEXT ? Stage.TEXT : Stage.ART;
                textStage.starting(begun.target + "|" + begun.mediaId + "|" + begun.askedAt, begun.textKind, sf.title, sf.by);
                if (stage != want) setStage(want);
                textButton.setVisibility(View.VISIBLE);
                float speed = sf.controls.speed ? startSpeed(begun) : 1f;
                textStage.transport().update(playingOld, playingOld, false, false, false, false, false,
                        LongForm.speedLabel(speed), Math.abs(speed - 1f) > 0.001f);
            } else if (stage != Stage.ART) setStage(Stage.ART);
            if (sf.quality) show(qualityLine, null);
            else { qualityLine.setText(""); qualityLine.setVisibility(View.GONE); }
            lyricsBadge.setVisibility(View.GONE);
            // The chapter line is reserved only for a long item, as the playing frame does (music has none).
            if (chapterLine != null) { chapterLine.setText(""); chapterLine.setVisibility(begun.longForm && !remote() ? View.INVISIBLE : View.GONE); }
            if (rail != null) rail.setVisibility(begun.longForm && !remote() ? View.INVISIBLE : View.GONE);
            wave.setVisibility(View.VISIBLE);
            wave.setSamples(null);
            wave.setMarks(null, -1, 0);
            detailFor = "";   // the old item's detail loads again if it turns out to stay
            renderArtwork(begun.art.isEmpty() ? null : Uri.parse(begun.art), true);
            renderTargets();
            tickPosition();
            return;
        }
        if (c == null && frame != null) { renderFrame(); return; }
        CharSequence name = meta.title != null ? meta.title : meta.displayTitle;
        boolean idleScreen = remote() && !hasItem && "IDLE".equals(remoteReach);
        boolean offScreen = remote() && !hasItem && ("OFF".equals(remoteReach) || "NOT_ON".equals(remoteReach));
        // This phone with nothing loaded: a place to start something, as a screen's start panel is.
        boolean idleHere = !remote() && c != null && c.isConnected() && !hasItem;
        if (hasItem) lastDrawn = NowPlayingNotes.entry(target, targetName, c);
        showStart(idleScreen ? "idle" : offScreen ? "off" : idleHere ? "here" : "");
        title.setTextColor(hasItem ? theme.ink : theme.inkMuted);
        if (hasItem) {
            namesMeta = meta;
            renderNames();
        } else {
            namesMeta = null;
            setNameLine(idleScreen ? "Play something on " + targetName : offScreen ? targetName + " is off" : "Nothing playing");
            show(artistLine, null);
            show(albumLine, null);
        }

        String line;
        if (!volumeLine.isEmpty()) line = volumeLine;
        else if (c == null) line = pending != null ? "Connecting…" : connectionLine;
        else if (remote()) line = remoteStatus;
        // A video's error is said once, on its stage (the overlay); music and the rest keep the line.
        else line = c.getPlayerError() != null ? VideoErrors.lineBelow(videoStage.state(), errorLine()) : "";
        if (failedStart != null) line = failedStart.failedLine(remote() ? targetName : "");
        // Local gaps (a seek on this phone) and a target switch speak here; a screen's own are in remoteStatus.
        reportTargetArrived(c, hasItem, nowMs);
        String gap = !remote() ? localSeek.line("This phone") : "";
        if (gap.isEmpty()) gap = targetIntent.line(targetName);
        if (!gap.isEmpty() && c != null && volumeLine.isEmpty()) line = gap;
        seekCue(remote() ? remoteStatus : gap);
        playCue(remote() ? remoteStatus : "");
        statusIsSleep = false;
        if (line.isEmpty() && !remote()) { line = SleepTimer.describeNow(); statusIsSleep = !line.isEmpty(); }
        // Kept, offline, its text never fetched (readalong spec 6.2): "Offline · the text was not kept yet".
        if (line.isEmpty() && !remote() && hasItem && textStage.notKept() && textStage.id().equals(c.getCurrentMediaItem().mediaId)) {
            line = TextStage.Rules.statusLine(true);
        }
        // A kept track says where it plays from (the spec's offline mark).
        boolean offlineMark = false;
        if (line.isEmpty() && !remote() && hasItem && fromPhone(c.getCurrentMediaItem())) {
            line = KeepLabels.playingFromPhone(this, c.getCurrentMediaItem().mediaId);
            offlineMark = true;
        }
        boolean failure = failedStart != null || (!remote() && c != null && c.getPlayerError() != null);
        status.setTextColor(failure ? theme.attention : theme.inkMuted);
        status.setText(offlineMark ? withPhoneGlyph(line) : line);
        // One line, always reserved; a long message shrinks to fit rather than adding a line.
        status.setVisibility(line.isEmpty() ? View.INVISIBLE : View.VISIBLE);
        status.setContentDescription(line);

        boolean playing = active(c);
        playPause.setImageResource(playing ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play);
        playPause.setContentDescription(playing ? "Pause" : "Play");
        enable(playPause, hasItem && can(Player.COMMAND_PLAY_PAUSE));
        enable(prev, hasItem && can(Player.COMMAND_SEEK_TO_PREVIOUS));
        // A chaptered book: Next goes to the next chapter (the last chapter falls back to the queue's rule).
        MediaController cc = controller;
        boolean chapterNext = !chapters.isEmpty() && !remote() && cc != null && chapters.nextStart(cc.getCurrentPosition()) >= 0;
        enable(next, canSkipNext() || chapterNext);
        // A video's Next that cannot be pressed says so to TalkBack.
        if (isVideo()) next.setContentDescription(TransportRow.forVideo(canSkipNext(), remote()).nextDescription);

        // Spoken word and video seek (±30 s, speed); music shuffles. The kind decides, not the length.
        MediaKind.Controls set = MediaKind.controls(kind());
        boolean jumps = set.jumps;
        leftEdgeBox.setVisibility(jumps ? View.VISIBLE : View.INVISIBLE);
        rightEdgeBox.setVisibility(jumps ? View.VISIBLE : View.INVISIBLE);
        enable(leftEdgeBox, jumps && can(Player.COMMAND_SEEK_BACK));
        enable(rightEdgeBox, jumps && can(Player.COMMAND_SEEK_FORWARD));

        boolean shuffled = c != null && c.getShuffleModeEnabled();
        int mode = c == null ? Player.REPEAT_MODE_OFF : c.getRepeatMode();
        toggle(shuffleButton, shuffled, hasItem && can(Player.COMMAND_SET_SHUFFLE_MODE), shuffled ? "Shuffle, on" : "Shuffle, off");
        // Long items trade shuffle for speed; music never shows one (the session holds it at 1x).
        float speed = c == null ? 1f : c.getPlaybackParameters().speed;
        shuffleButton.setVisibility(jumps ? View.GONE : View.VISIBLE);
        speedButton.setVisibility(jumps ? View.VISIBLE : View.GONE);
        speedButton.setText(LongForm.speedLabel(speed));
        speedButton.setTextColor(Math.abs(speed - 1f) > 0.001f ? theme.primary : theme.ink);
        boolean speedOk = jumps && can(Player.COMMAND_SET_SPEED_AND_PITCH);
        speedButton.setContentDescription(speedOk || !remote() ? "Speed " + LongForm.speedLabel(speed) : "Speed, not available on this screen");
        enable(speedButton, speedOk);
        repeatButton.setImageResource(mode == Player.REPEAT_MODE_ONE ? R.drawable.daylight_np_repeat_one : R.drawable.daylight_np_repeat);
        toggle(repeatButton, mode != Player.REPEAT_MODE_OFF, hasItem && can(Player.COMMAND_SET_REPEAT_MODE),
                mode == Player.REPEAT_MODE_ONE ? "Repeat one" : mode == Player.REPEAT_MODE_ALL ? "Repeat all" : "Repeat, off");
        boolean chapterList = chapterList();
        toggle(queueButton, stage == Stage.QUEUE, hasItem, stage == Stage.QUEUE ? (chapterList ? "Hide the chapters" : "Hide the queue")
                : chapterList ? "Chapters" : "Queue");
        toggle(lyricsButton, stage == Stage.LYRICS, hasItem && (!lyrics.isEmpty() || (lyricsLoading && stage == Stage.LYRICS)),
                lyrics.isEmpty() ? "No lyrics" : stage == Stage.LYRICS ? "Hide the lyrics" : "Lyrics");
        // Lyrics to be had read as ink, not the muted grey of a toggle that is off.
        if (stage != Stage.LYRICS && !lyrics.isEmpty()) lyricsButton.setImageTintList(ColorStateList.valueOf(theme.ink));
        // A text item (home's textKind): the Text button in lyrics' slot and a Text badge on the cover (spec 5.1);
        // their state is drawn after loadDetail below, once the text stage holds this item.
        String textKind = hasItem ? NodeItems.textKind(c.getCurrentMediaItem()) : "";
        boolean textItem = !textKind.isEmpty();
        boolean lyricsBadgeShown = hasItem && !textItem && Chrome.showsLyrics(kind()) && !lyrics.isEmpty() && !jumps;
        // A book, a talk, a course or a video: no repeat and no lyrics; speed, ±30 s and sleep stay.
        repeatButton.setVisibility(set.repeat ? View.VISIBLE : View.GONE);
        lyricsButton.setVisibility(set.lyrics && !textItem ? View.VISIBLE : View.GONE);
        toggle(outputButton, remote(), true, "Play on: " + targetName);
        // Tinted like the row's other icons when off (it has no on state); the drawable itself is black.
        moreButton.setImageTintList(ColorStateList.valueOf(theme.inkMuted));
        enable(moreButton, hasItem || (!remote() && SleepTimer.isSet()));
        // The lyrics stay up across a track change while the next track's are fetched; only "none" goes back to the cover.
        if (stage == Stage.LYRICS && ((lyrics.isEmpty() && !lyricsLoading) || !set.lyrics)) setStage(Stage.ART);
        // A non-text item after a text item (a Plex track in a mixed playlist): the cover, no snackbar (spec 5.8).
        // Recreated with the text up and the player not connected yet: the text stage waits (Loading) for its item.
        boolean awaitingItem = reopenText && c == null;
        if (reopenText && c != null && !hasItem) reopenText = false;
        if (stage == Stage.TEXT && !textItem && !awaitingItem) setStage(Stage.ART);
        if (!hasItem && stage != Stage.ART && !awaitingItem) setStage(Stage.ART);

        boolean pad = padHere();
        padToggle.setVisibility(pad ? View.VISIBLE : View.GONE);
        padToggle.setImageTintList(ColorStateList.valueOf(padShown ? theme.primary : theme.ink));
        if (!pad && padShown) showPad(false);
        // On the pad, the screen's own state (off, not on, can't reach home) when no press is being answered.
        if (padShown && SystemClock.elapsedRealtime() >= padLineUntil) padStatus.setText(line);

        loadDetail(hasItem ? c.getCurrentMediaItem() : null);
        // After loadDetail: the stage holds this item's state (a new item's header never shows the last text's title).
        // loadDetail (just above) has opened this item on the text stage: its state is this item's from the first render.
        boolean textHere = textItem && textStage.id().equals(c.getCurrentMediaItem().mediaId);
        boolean textNone = textHere && textStage.phase() == TextStage.Phase.NONE;
        toggle(textButton, stage == Stage.TEXT, hasItem && textItem && !textNone, TextWords.TEXT);
        if (textNone) textButton.setAlpha(0.38f);
        else if (stage != Stage.TEXT && textHere && textStage.hasText()) textButton.setImageTintList(ColorStateList.valueOf(theme.ink));
        textButton.setVisibility(textItem ? View.VISIBLE : View.GONE);
        if (textItem != badgeIsText) {
            badgeIsText = textItem;
            lyricsBadge.setCompoundDrawablesRelativeWithIntrinsicBounds(textItem ? R.drawable.daylight_np_text : R.drawable.daylight_np_lyrics, 0, 0, 0);
            lyricsBadge.setContentDescription(textItem ? "Show the text" : "Show the lyrics");
            UiTelemetry.tag(lyricsBadge, textItem ? "cover.text-badge" : "cover.lyrics-badge");
        }
        lyricsBadge.setText(textItem ? TextWords.TEXT : lyrics.synced ? "Lyrics" : "Lyrics (text)");
        boolean textBadgeShown = textHere && textStage.hasText();
        lyricsBadge.setVisibility((lyricsBadgeShown || textBadgeShown) && stage == Stage.ART ? View.VISIBLE : View.GONE);
        if (textItem) {
            textStage.setHeader(meta.title != null ? meta.title : meta.displayTitle, meta.artist != null ? meta.artist : meta.albumTitle);
            float sp = c.getPlaybackParameters().speed;
            textStage.transport().update(playing, hasItem && can(Player.COMMAND_PLAY_PAUSE), hasItem && can(Player.COMMAND_SEEK_TO_PREVIOUS),
                    canSkipNext() || chapterNext, jumps && can(Player.COMMAND_SEEK_BACK), jumps && can(Player.COMMAND_SEEK_FORWARD),
                    speedOk, LongForm.speedLabel(sp), Math.abs(sp - 1f) > 0.001f);
        }
        if (!posterGone) art.setAlpha(1f);
        renderArtwork(hasItem ? pickArt(meta) : null, hasItem);
        settleTalk();
        syncVideoSurface();
        renderVideoStage();
        closePipWhenNothingToShow();
        applyLayout();
        renderTargets();
        if (stage == Stage.QUEUE) fillQueue();
        tickPosition();
        applyOverlayInk();
    }

    /**
     * The first frame before a controller answers (FirstFrame): what was already shown for
     * this target, greyed when it is not live (reconnecting, a screen's remembered answer),
     * every control off, and a line saying what it waits for. Laid out as the playing frame.
     */
    private void renderFrame() {
        FirstFrame f = frame;
        NowPlayingNote.Entry e = f.entry;
        boolean live = f.why == FirstFrame.Why.CONNECTING;
        title.setText(e.title);
        title.setTextColor(live ? theme.ink : theme.inkMuted);
        show(artistLine, remote() ? null : e.artist);
        show(albumLine, null);
        showStart("");
        statusIsSleep = false;
        String line = f.line(remote() ? targetName : "");
        status.setText(line);
        status.setVisibility(View.VISIBLE);
        status.setContentDescription(line);
        playPause.setImageResource(e.playing ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play);
        playPause.setContentDescription(e.playing ? "Pause" : "Play");
        enable(playPause, false);
        enable(prev, false);
        enable(next, false);
        for (View v : new View[] { shuffleButton, repeatButton, queueButton, lyricsButton, speedButton, leftEdgeBox, rightEdgeBox }) enable(v, false);
        moreButton.setImageTintList(ColorStateList.valueOf(theme.inkMuted));
        enable(moreButton, false);
        lyricsBadge.setVisibility(View.GONE);
        boolean longItem = e.durationMs >= FirstTap.LONG_MS;
        if (chapterLine != null && chapters.isEmpty()) chapterLine.setVisibility(longItem && !remote() ? View.INVISIBLE : View.GONE);
        if (rail != null && chapters.isEmpty()) rail.setVisibility(longItem && !remote() ? View.INVISIBLE : View.GONE);
        wave.setVisibility(View.VISIBLE);
        art.setAlpha(live ? 1f : 0.6f);
        renderArtwork(e.artworkUrl.isEmpty() ? null : Uri.parse(e.artworkUrl), true);
        renderTargets();
        tickPosition();
    }

    /**
     * Sets a line that may be empty. Its space is kept either way (INVISIBLE, never GONE):
     * details arrive after the first draw, and the screen must not move when they do.
     */
    private static void show(TextView v, CharSequence text) {
        v.setText(TextUtils.isEmpty(text) ? "" : text);
        v.setVisibility(TextUtils.isEmpty(text) ? View.INVISIBLE : View.VISIBLE);
    }

    /**
     * The name lines (TitleLines): music as a sleeve (artist, title, album (year)); a book, talk
     * or course as a book (chapter or part, then the book, then the author, the author's line
     * moved under the book's). A line equal to another is dropped.
     */
    private void renderNames() {
        MediaMetadata meta = namesMeta;
        if (meta == null) return;
        boolean book = longForm();
        CharSequence name = meta.title != null ? meta.title : meta.displayTitle;
        Integer y = meta.releaseYear != null ? meta.releaseYear : meta.recordingYear;
        // A screen's player names the screen as the artist; that is the top bar's job.
        String by = remote() || meta.artist == null ? "" : meta.artist.toString();
        TitleLines l = TitleLines.of(book, book ? chapterName : "", name == null ? "" : name.toString(),
                meta.albumTitle == null ? "" : meta.albumTitle.toString(), by, y == null ? 0 : y);
        placeByLine(book);
        setNameLine(l.title);
        show(albumLine, l.album);
        show(artistLine, l.by);
        // A book whose part and book share a name shows no book line, but keeps its place: the
        // Starting frame reserved it, and collapsing it when the item landed moved the cover
        // and every line under it (2026-11-27, Inferno).
    }

    /** The title, set only when it changed (a reset restarts the marquee). */
    private void setNameLine(CharSequence text) {
        int lines = TitleLines.titleMaxLines(isVideo());
        if (title.getMaxLines() != lines) {
            title.setSingleLine(lines == 1);
            if (lines > 1) { title.setMaxLines(lines); title.setEllipsize(TextUtils.TruncateAt.END); }
            else { title.setEllipsize(TextUtils.TruncateAt.MARQUEE); title.setSelected(true); }
        }
        if (!TextUtils.equals(title.getText(), text)) title.setText(text);
    }

    /** Music: the artist above the title; a book: the author under the book's title. */
    private void placeByLine(boolean book) {
        if (byLineBelow == book) return;
        byLineBelow = book;
        ViewGroup box = (ViewGroup) artistLine.getParent();
        if (box == null) return;
        box.removeView(artistLine);
        int at = book ? box.indexOfChild(albumLine) + 1 : box.indexOfChild(title);
        box.addView(artistLine, at);
    }

    /**
     * "Playing from this phone" with the on-this-phone glyph before it, in the line's own muted
     * colour (an image span, so the line stays centred and shrinks to fit as before).
     */
    private CharSequence withPhoneGlyph(String line) {
        android.graphics.drawable.Drawable d = getDrawable(net.kckern.daylight.shellkit.R.drawable.daylight_ic_on_phone).mutate();
        int size = Math.round(status.getTextSize() * 1.1f);
        d.setBounds(0, 0, size, size);
        d.setTint(theme.inkMuted);
        android.text.SpannableStringBuilder b = new android.text.SpannableStringBuilder("\u00A0 ").append(line);
        b.setSpan(new android.text.style.ImageSpan(d, android.os.Build.VERSION.SDK_INT >= 29 ? android.text.style.DynamicDrawableSpan.ALIGN_CENTER : android.text.style.DynamicDrawableSpan.ALIGN_BASELINE), 0, 1, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return b;
    }

    /** The quality line is music's: a book, talk, course or video has none (and keeps no space for it). */
    private void showQuality() {
        if (!Chrome.showsQuality(kind())) { qualityLine.setText(""); qualityLine.setVisibility(View.GONE); return; }
        show(qualityLine, quality);
    }

    /** "All Eyez On Me (1996)", the album alone, or the year alone. */
    private static String albumLine(MediaMetadata meta) {
        String album = meta.albumTitle == null ? "" : meta.albumTitle.toString();
        Integer year = meta.releaseYear != null ? meta.releaseYear : meta.recordingYear;
        if (year == null || year <= 0) return album;
        return album.isEmpty() ? String.valueOf(year) : album + " (" + year + ")";
    }

    /**
     * Whether play/pause should read "pause": the player means to play AND holds something
     * loaded. A stopped player keeps playWhenReady, so that alone would show pause on a
     * stopped screen.
     */
    private static boolean active(Player c) {
        if (c == null || !c.getPlayWhenReady()) return false;
        int state = c.getPlaybackState();
        return state == Player.STATE_READY || state == Player.STATE_BUFFERING;
    }

    /** A row icon that says its state by tint: the accent when on, muted ink when off. */
    private void toggle(ImageButton b, boolean on, boolean enabled, String description) {
        b.setImageTintList(ColorStateList.valueOf(on ? theme.primary : theme.inkMuted));
        b.setContentDescription(description);
        b.setSelected(on);
        enable(b, enabled);
    }

    // ── a share's HD upgrade (ShareUpgrade): the mark, the inset, the swap ─────────

    private final ShareUpgrade upgrade = new ShareUpgrade();
    private boolean upgradeAsked;
    /** The media service is moving this phone's share to its file (SeamlessUpgrade): the mark and the inset stay until it says. */
    private boolean upgradeExpandPending;
    private boolean insetShown, insetBackdrop;
    private int insetHeight = -1;
    private LinearLayout upgradeMark;
    private TextView upgradeWords;
    private android.widget.ProgressBar upgradeBar;

    /** The "HD" mark: a small dark pill (the words and a thin bar), at the bottom-start corner of the picture's frame. */
    private void buildUpgradeMark() {
        upgradeMark = new LinearLayout(this);
        upgradeMark.setOrientation(LinearLayout.HORIZONTAL);
        upgradeMark.setGravity(Gravity.CENTER_VERTICAL);
        upgradeMark.setPadding(dp(Space.S), 0, dp(Space.S), 0);
        upgradeMark.setBackground(DaylightTheme.round(0xb3000000, dp(Space.S)));
        upgradeMark.setVisibility(View.GONE);
        upgradeMark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        UiTelemetry.tag(upgradeMark, "video.hd-upgrade");
        upgradeWords = new TextView(this);
        upgradeWords.setTextColor(0xffffffff);
        upgradeWords.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 12);
        upgradeWords.setTypeface(android.graphics.Typeface.create("sans-serif-condensed", android.graphics.Typeface.BOLD));
        upgradeWords.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        upgradeMark.addView(upgradeWords, new LinearLayout.LayoutParams(-2, -2));
        upgradeBar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        upgradeBar.setMax(100);
        upgradeBar.setProgressTintList(ColorStateList.valueOf(0xffffffff));
        upgradeBar.setProgressBackgroundTintList(ColorStateList.valueOf(0x66ffffff));
        upgradeBar.setIndeterminateTintList(ColorStateList.valueOf(0xffffffff));
        upgradeBar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(dp(32), dp(Space.XS));
        bl.setMarginStart(dp(Space.S));
        upgradeMark.addView(upgradeBar, bl);
        artFrame.addView(upgradeMark, new FrameLayout.LayoutParams(-2, dp(Space.L), Gravity.BOTTOM | Gravity.START));
    }

    /**
     * Follows the share the player holds while its HD file downloads: asks its job every few seconds, shows the mark,
     * insets this phone's own picture, reloads it on the file when ready (the swap) and lets the frame grow back. Every
     * tick; one question at a time; nothing is sent to a screen.
     */
    private void updateUpgrade(MediaController c) {
        if (upgradeMark == null) return;
        long now = SystemClock.elapsedRealtime();
        MediaItem cur = c == null || !c.isConnected() || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        // While starting, nothing provisional is on screen yet: the Starting frame has the share.
        ShareRef ref = cur == null || starting != null ? null : shareOf(cur);
        onUpgrade(upgrade.watch(ref, !remote(), now), now);
        // Mirroring a screen: the mark is what the screen's session says it shows (currentItem.share.upgrade).
        if (remote()) onUpgrade(upgrade.onScreen(ref, now), now);
        if (!upgradeAsked && io != null && upgrade.mayAsk(now)) {
            final ShareRef r = upgrade.ref();
            final String key = upgrade.key();
            final String id = r.statusId();
            final int index = r.playlist() ? r.index : -1;
            final String held = r.playlist() ? r.playlistId + ":" + r.index : "";
            final String shown = r.playlist() && cur != null && !cur.mediaId.startsWith("share:") && !isRequest(cur.mediaId) ? cur.mediaId : "";
            upgradeAsked = true;
            io.execute(() -> {
                JSONObject reply = null;
                try { reply = new JSONObject(media.shareStatus(id, held, index, shown, 6000)); } catch (Exception unreachable) { /* asked again in a while */ }
                final JSONObject answer = reply;
                main.post(() -> {
                    upgradeAsked = false;
                    ShareUnavailable.note(answer);
                    long at = SystemClock.elapsedRealtime();
                    if (key.equals(upgrade.key())) onUpgrade(upgrade.onReply(answer, at), at);
                    drawUpgrade();
                });
            });
        }
        drawUpgrade();
    }

    private void onUpgrade(ShareUpgrade.Event e, long now) {
        switch (e) {
            case SHOWN:
                note("share.upgrade.shown", "item", upgrade.key(), "percent", upgrade.percent(), "inset", upgrade.inset());
                break;
            case SWAP:
                swapShareToFile(now);
                break;
            case CLEARED:
                upgradeExpandPending = false;
                note("share.upgrade.cleared", "item", upgrade.key(), "reason", upgrade.clearReason(), "shownMs", upgrade.shownForMs());
                break;
            default:
                break;
        }
    }

    /**
     * The share's file is ready while this phone plays the stream: the media service moves to it seamlessly
     * (SeamlessUpgrade: the file prepared in a second, muted player while the stream plays on, then the picture and the
     * sound handed over at the same place, with no new item, no stall and no spinner). A paused share stays paused. The
     * frame grows back as the file takes over; a file not ready in time leaves the stream and the mark, and the swap is
     * tried again later.
     */
    private void swapShareToFile(long now) {
        MediaController c = controller;
        MediaItem cur = c == null || !c.isConnected() || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        ShareRef ref = shareOf(cur);
        if (remote() || cur == null || ref == null || ref.playlist() || isRequest(cur.mediaId)) {
            note("share.upgrade.swap-skipped", "item", upgrade.key(), "why", cur == null ? "no-item" : "not-a-share");
            onUpgrade(upgrade.swapped(now), now);
            return;
        }
        final String key = upgrade.key();
        upgradeExpandPending = true;
        DaylightMediaService.upgradeShare(cur.mediaId, outcome -> {
            long at = SystemClock.elapsedRealtime();
            upgradeExpandPending = false;
            if (!key.equals(upgrade.key())) return;
            if (outcome.ok) {
                note("share.upgrade.swap", "item", key, "how", outcome.how, "gapMs", outcome.gapMs, "jumpMs", outcome.jumpMs,
                        "positionMs", outcome.positionMs, "paused", outcome.paused, "preparedMs", outcome.waitedMs);
                onUpgrade(upgrade.swapped(at), at);
            } else {
                note("share.upgrade.swap-skipped", "item", key, "why", outcome.why, "retryMs", ShareUpgrade.RETRY_MS, "waitedMs", outcome.waitedMs);
                upgrade.swapFailed(at);
            }
            drawUpgrade();
        });
    }

    /** The mark's words and bar, its place, and the picture's inset (this phone only), as the upgrade stands. */
    private void drawUpgrade() {
        if (upgradeMark == null) return;
        // Through the swap's reload the player briefly holds a request, not a video: the mark and the inset stay.
        // Under the error overlay the mark is not drawn (the swap still comes, and plays the file).
        // The small window is the picture alone: no mark, no inset there.
        boolean show = upgrade.showing() && (isVideo() || upgradeExpandPending) && videoError.getVisibility() != View.VISIBLE
                && !(inPip || isInPictureInPictureModeSafe());
        if (show) {
            String words = upgrade.words();
            if (!words.contentEquals(upgradeWords.getText())) upgradeWords.setText(words);
            int p = upgrade.percent();
            upgradeBar.setIndeterminate(p < 0);
            if (p >= 0) upgradeBar.setProgress(p);
            upgradeMark.setContentDescription(upgrade.description());
        }
        if (show != (upgradeMark.getVisibility() == View.VISIBLE)) {
            upgradeMark.animate().cancel();
            if (show) {
                upgradeMark.setAlpha(0f);
                upgradeMark.setVisibility(View.VISIBLE);
                upgradeMark.animate().alpha(1f).setDuration(Motion.SHORT_MS).start();
            } else {
                upgradeMark.animate().alpha(0f).setDuration(UpgradeInset.EXPAND_MS)
                        .withEndAction(() -> { upgradeMark.setVisibility(View.GONE); upgradeMark.setAlpha(1f); }).start();
            }
        }
        boolean inset = show && upgrade.inset() && !remote();
        int h = videoSurface.getHeight(), w = videoSurface.getWidth();
        if (inset != insetShown) {
            insetShown = inset;
            insetHeight = h;
            videoSurface.animate().cancel();
            videoSurface.animate().scaleX(inset ? UpgradeInset.SCALE : 1f).scaleY(inset ? UpgradeInset.SCALE : 1f)
                    .translationY(UpgradeInset.translationY(h, inset))
                    .setDuration(inset ? Motion.MOVE_MS : UpgradeInset.EXPAND_MS).setInterpolator(Motion.standard()).start();
        } else if (inset && h != insetHeight) {
            // The window changed under an inset picture (a rotation, fullscreen): the same inset in the new frame.
            insetHeight = h;
            videoSurface.setScaleX(UpgradeInset.SCALE);
            videoSurface.setScaleY(UpgradeInset.SCALE);
            videoSurface.setTranslationY(UpgradeInset.translationY(h, true));
        }
        // On dark behind the inset picture (fullscreen is black already); a layout pass may clear it, so it is checked each time.
        if (inset && (!insetBackdrop || artFrame.getBackground() == null)) {
            insetBackdrop = true;
            artFrame.setBackgroundColor(0xff000000);
        } else if (!inset && insetBackdrop) {
            insetBackdrop = false;
            artFrame.setBackground(null);
        }
        // The mark in the margin under the inset picture; over the corner of a screen's poster otherwise.
        ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) upgradeMark.getLayoutParams();
        int start = inset ? Math.max(dp(Space.XS), UpgradeInset.sideMargin(w)) : dp(Space.S);
        int bottom = inset ? Math.max(dp(2), (UpgradeInset.bottomMargin(h) - dp(Space.L)) / 2) : dp(Space.S);
        if (lp.getMarginStart() != start || lp.bottomMargin != bottom) {
            lp.setMarginStart(start);
            lp.bottomMargin = bottom;
            upgradeMark.setLayoutParams(lp);
        }
    }

    /** The display-only frame for a playlist item that is not playing yet (ItemStartingFrame): it only reads, never sends. */
    private final ItemStartingFrame itemFrame = new ItemStartingFrame();
    private boolean itemAsked;
    private long itemAskedAt;

    /**
     * The share the player's current item carries: a screen's item names it in its metadata (ScreenPlayer, from
     * {@code currentItem.share}); an item under a legacy id ("share:<job>", "share:pl-<id>:<i>") in its id. Null for none.
     */
    static ShareRef shareOf(MediaItem item) {
        if (item == null) return null;
        android.os.Bundle x = item.mediaMetadata.extras;
        if (x != null) {
            ShareRef s = ShareRef.of(x.getString(ShareRef.EXTRA_JOB), x.getString(ShareRef.EXTRA_PLAYLIST), x.getInt(ShareRef.EXTRA_INDEX, -1));
            if (s != null) return s.withUpgrade(x.getBoolean(ShareRef.EXTRA_UPGRADE, false), x.getFloat(ShareRef.EXTRA_UPGRADE_PROGRESS, -1f));
        }
        return ShareRef.ofLegacy(item.mediaId);
    }

    /** The share the controller's current item carries (shareOf), or null. Main thread. */
    private ShareRef heldShare() {
        MediaController c = controller;
        MediaItem item = c == null || !c.isConnected() || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        return shareOf(item);
    }

    private void updateItemFrame(MediaController c) {
        if (c == null || c.getMediaItemCount() == 0 || c.getCurrentMediaItem() == null) { itemFrame.onPlayer(null, false, false, 0); return; }
        boolean was = itemFrame.active();
        MediaItem current = c.getCurrentMediaItem();
        ShareRef held = shareOf(current);
        // A screen's playlist item is the video's own id with its share as metadata; an older one shows a legacy id.
        String shown = held != null && held.playlist() && !current.mediaId.startsWith("share:")
                ? current.mediaId : ItemStartingFrame.contentIdOf(current.mediaId);
        boolean active = itemFrame.onPlayer(shown, held, c.isPlaying(),
                c.getPlaybackState() == Player.STATE_BUFFERING, Math.max(0, c.getCurrentPosition()));
        if (!active) { itemAsked = false; return; }
        long now = SystemClock.elapsedRealtime();
        // Ask for the item's job about once a second, one question at a time; nothing is sent to the player or the screen.
        if (!itemAsked && io != null && now - itemAskedAt >= 1000 && itemFrame.mayAsk(now)) {
            itemAsked = true;
            itemAskedAt = now;
            final String playlist = itemFrame.pollPlaylist(), heldId = itemFrame.heldContentId(), shownId = itemFrame.shownContentId();
            final int heldIndex = itemFrame.heldIndex();
            io.execute(() -> {
                JSONObject reply = null;
                try { reply = new JSONObject(media.shareStatus(playlist, heldId, heldIndex, shownId, 6000)); } catch (Exception unreachable) { /* the frame keeps its words */ }
                final JSONObject answer = reply;
                main.post(() -> {
                    itemAsked = false;
                    ShareUnavailable.note(answer);
                    if (heldId.equals(itemFrame.heldContentId())) itemFrame.onReply(answer, SystemClock.elapsedRealtime());
                });
            });
        }
        String words = itemFrame.words(remote() ? targetName : "this phone");
        if (!words.isEmpty()) {
            status.setText(words);
            status.setContentDescription(words);
            status.setVisibility(View.VISIBLE);
        }
        wave.setFraction(itemFrame.fraction(), "");
        if (!was) note("player.item-starting", "held", itemFrame.heldContentId());
    }

    private void tickPosition() {
        main.removeCallbacks(ticker);
        updateItemFrame(controller);
        updateUpgrade(controller);
        if (!FullscreenPill.withoutClock(VideoHeal.notice()).equals(lastHealNotice)) renderVideoStage();
        MediaController c = controller;
        // Landing is the render's job, on the next frame: only when it would land (a share still waiting on its landing
        // intent keeps the Starting frame and the 200 ms tick below, never a render per tick).
        if (starting != null && c != null && c.getMediaItemCount() > 0 && startedNow(c, c.getMediaMetadata())
                && screenShareMayLand(c, SystemClock.elapsedRealtime())) { renderLoop.postRender(); return; }
        if (starting != null) {
            // Nothing of the old item's time shows under the new title.
            wave.setEnabled(false);
            // A share's bar follows the job's fetch (the screen's intro shows the same fraction).
            wave.setFraction(starting.isShare() && share != null ? share.fraction() : 0f, "");
            elapsed.setText("");
            remaining.setText("");
            main.postDelayed(ticker, 200);
            return;
        }
        if (c == null && frame != null) {
            // The first frame's place: carried forward while it is the mini player's live entry.
            long now = SystemClock.elapsedRealtime();
            float f = frame.fractionAt(now);
            long at = frame.positionAt(now), d = frame.entry.durationMs;
            wave.setEnabled(false);
            wave.setDurationMs(d > 0 ? d : 0);
            wave.setFraction(Math.max(0f, f), clock(at) + (d > 0 ? " of " + clock(d) : ""));
            elapsed.setText(clock(at));
            remaining.setText(d > 0 ? timeDisplay.right(at, d, 1f) : "");
            if (frame.why == FirstFrame.Why.CONNECTING && frame.entry.playing) main.postDelayed(ticker, 200);
            return;
        }
        // A sleep timer's line counts down with the clock, not only when the player says something.
        if (statusIsSleep) {
            String sleep = SleepTimer.describeNow();
            if (sleep.isEmpty()) renderLoop.postRender();
            else if (!sleep.contentEquals(status.getText())) { status.setText(sleep); status.setContentDescription(sleep); }
        }
        long duration = c == null ? C.TIME_UNSET : c.getDuration();
        boolean known = duration != C.TIME_UNSET && duration > 0;
        boolean any = c != null && c.getMediaItemCount() > 0;
        String item = any && c.getCurrentMediaItem() != null ? c.getCurrentMediaItem().mediaId : "";
        if (!item.equals(clockItem)) { clock.reset(); clockItem = item; }
        long now = SystemClock.elapsedRealtime();
        if (c != null) clock.report(Math.max(0, c.getCurrentPosition()), c.isPlaying(), now);
        long position = clock.at(now);
        // A seek on this phone holds its place until the stream has caught up (an HLS seek may briefly report the old place).
        if (!remote() && c != null) {
            localSeek.report(Math.max(0, c.getCurrentPosition()), now, c.getPlaybackState() == Player.STATE_BUFFERING, false, "");
            if (localSeek.isOpen()) position = localSeek.intent();
        }
        if (known) position = Math.min(position, duration);
        wave.setEnabled(known && can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM));
        wave.setDurationMs(known ? duration : 0);
        wave.setVisibility(any ? View.VISIBLE : View.INVISIBLE);
        if (!wave.scrubbing()) {
            wave.setFraction(known ? position / (float) duration : 0f, clock(position) + (known ? " of " + clock(duration) : ""));
            if (!any) { elapsed.setText(""); remaining.setText(""); }
            else if (!known) { elapsed.setText(clock(position)); remaining.setText(""); }
            else setTimes(position, duration, c.getPlaybackParameters().speed);
        }
        if (stage == Stage.LYRICS) lyricsView.setPosition(position);
        // The text's mark from the same clock (it never waits for a player report); paused, it stays put.
        textStage.tick(item, position, known ? duration : 0, c != null && c.isPlaying(), stage == Stage.TEXT, now);
        if (searchBlock >= 0) playSearchBlock();
        // The pause moment the reading's screen-on minute counts from; the minute runs out on a paused tick (1 s).
        boolean playingNow = active(c);
        pausedAtMs = ReadingLifecycle.pausedAt(wasPlaying, playingNow, pausedAtMs, now);
        wasPlaying = playingNow;
        updateKeepScreenOn();
        if (stage == Stage.TEXT) textStage.transport().setProgress(position, known ? duration : 0, any ? clock(position) : "",
                any && known ? timeDisplay.right(position, duration, c.getPlaybackParameters().speed) : "");
        renderChapters(position, known ? duration : 0, c == null ? 1f : c.getPlaybackParameters().speed);
        renderStrip(position, known ? duration : 0);
        if (c != null && c.isPlaying()) main.postDelayed(ticker, stage == Stage.LYRICS || stage == Stage.TEXT ? 100 : 200);
        else if (c != null) main.postDelayed(ticker, 1000);
    }

    // ── the track's waveform, quality and lyrics ─────────────────────────────

    /**
     * The track's waveform and quality, its chapters and its lyrics: asked at the same time
     * (one after another, a song waited on a chapters call it never needed), each dropped
     * before it is sent when the track has changed meanwhile. A song under 20 minutes is not
     * asked for chapters. The lyrics stage stays up across a track change, saying it is
     * loading, and goes back to the cover only when the new track has none.
     */
    private void loadDetail(MediaItem item) {
        String id = item == null ? "" : item.mediaId;
        if (id == null || id.indexOf(':') <= 0 || isRequest(id)) id = "";
        if (id.equals(detailFor)) return;
        // The queue moved on (an item was here and no start was tapped: a start clears detailFor), or an item opened.
        final boolean advance = !detailFor.isEmpty();
        final String before = detailFor;
        detailFor = id;
        detailWant = id;
        // A text item has its text in lyrics' place: its lyrics are never asked for.
        final String textKind = id.isEmpty() ? "" : NodeItems.textKind(item);
        wave.setSamples(null);
        quality = "";
        showQuality();
        lyrics = TrackDetail.Lyrics.NONE;
        // A video has no waveform, quality line, lyrics or (yet) chapters: none of them is asked for.
        final boolean startingVideo = starting != null && starting.video;
        final boolean asksDetail = Chrome.asksDetail(kind(), startingVideo);
        final boolean asksChapters = Chrome.asksChapters(kind(), startingVideo);
        lyricsLoading = !id.isEmpty() && asksDetail && textKind.isEmpty();
        if (lyricsLoading && stage == Stage.LYRICS) lyricsView.setLoading("Loading lyrics…");
        else lyricsView.setLyrics(lyrics);
        chapters = Chapters.NONE;
        listedChapter = -1;
        // A text item's stage and its text (spec 5.6 to 5.8): asked now, with the rest, only on an open or a change.
        final boolean fromTextStage = advance && stage == Stage.TEXT;
        long startAt = !id.isEmpty() && id.equals(landedId) ? landedAtMs : -1;
        landedId = null;
        landedAtMs = -1;
        // When home heard that place (the payload's lastPlayedAt): text.resume's hours away.
        textStage.open(id, textKind, SystemClock.elapsedRealtime(), startAt, startAt >= 0 ? NodeItems.lastPlayedAtMs(item) : 0);
        if (!id.isEmpty()) openTextStage(textKind, advance);
        RetainedText held = retainedText;
        retainedText = null;
        if (held != null && held.id.equals(id) && !textKind.isEmpty()) {
            // The same item across a recreate of this screen: its text again from memory, at the same place.
            if (textStage.adopt(id, held.model, held.from, SystemClock.elapsedRealtime()) != null) {
                if (held.held) textStage.reading().holdAgain();
                if (held.place != null) textStage.reading().restore(held.place);
            }
            Log.i(TAG, "now playing detail: text held across a recreate");
        } else if (TextStage.Rules.asks(id, before, textKind)) askText(id, fromTextStage);
        if (id.isEmpty()) return;
        final String forId = id;
        final long started = SystemClock.elapsedRealtime();
        MediaController mc0 = controller;
        long knownMs = NodeItems.durationMs(item, mc0 == null ? C.TIME_UNSET : mc0.getDuration());
        boolean askChapters = asksChapters && !remote() && !(knownMs > 0 && knownMs < FirstTap.LONG_MS);
        if (!asksDetail) return;
        // A talk has no waveform asked (its stage is the picture or the text; DetailWarm skips it too).
        if (Chrome.asksLevels(kind(), startingVideo, NodeItems.hasPicture(item), textKind)) detail(forId, () -> {
            final boolean[] cached = { false };
            JSONObject levels = ask(() -> cachedAnswer(media.trackLevels(forId, WAVE_SAMPLES, 8000), cached));
            main.post(() -> {
                if (!forId.equals(detailFor)) return;
                wave.setSamples(TrackDetail.samples(levels));
                quality = TrackDetail.quality(levels);
                showQuality();
                // "(cached)": the preloader asked ahead and the payload answered from memory (DetailCache).
                Log.i(TAG, "now playing detail: waveform in " + (SystemClock.elapsedRealtime() - started) + " ms"
                        + (cached[0] ? " (cached)" : ""));
            });
        });
        // A long item's chapters (spec: ops:docs/superpowers/specs/2026-11-26-phone-audiobook-chapters.md).
        if (askChapters) detail(forId, () -> {
            JSONObject marks = ask(() -> media.trackChapters(forId, 10000));
            main.post(() -> {
                if (!forId.equals(detailFor) || marks == null) return;
                MediaController mc = controller;
                long fileMs = mc == null || mc.getDuration() == C.TIME_UNSET ? 0 : mc.getDuration();
                chapters = Chapters.parse(marks, fileMs);
                if (chapters.isEmpty()) return;
                JSONObject body = marks.optJSONObject("chapters");
                note("player.chapters", "count", chapters.count(), "provider", body == null ? "" : body.optString("provider"));
                Log.i(TAG, "now playing detail: " + chapters.count() + " chapters");
                if (stage == Stage.QUEUE) fillQueue();
                render();
                tickPosition();
            });
        });
        if (textKind.isEmpty()) detail(forId, () -> {
            final boolean[] cached = { false };
            JSONObject words = ask(() -> cachedAnswer(media.trackLyrics(forId, 10000), cached));
            main.post(() -> {
                if (!forId.equals(detailFor)) return;
                lyrics = TrackDetail.lyrics(words);
                lyricsLoading = false;
                lyricsView.setLyrics(lyrics);
                Log.i(TAG, "now playing detail: lyrics " + (lyrics.isEmpty() ? "none" : lyrics.synced ? "synced" : "plain")
                        + " in " + (SystemClock.elapsedRealtime() - started) + " ms" + (cached[0] ? " (cached)" : ""));
                note("player.detail", "lyrics", lyrics.isEmpty() ? "none" : lyrics.synced ? "synced" : "plain",
                        "chapters", askChapters, "ms", SystemClock.elapsedRealtime() - started, "cached", cached[0]);
                render();
            });
        });
    }

    /** The stage a text item opens on (TextStage.Rules.opening); only ever from the cover to the text, or back. */
    private void openTextStage(String textKind, boolean advance) {
        String saved = textKind.isEmpty() ? null : getSharedPreferences(TextPrefs.PREFS, MODE_PRIVATE).getString(TextPrefs.stageKey(textKind), null);
        boolean reopen = reopenText;
        reopenText = false;
        TextStage.Open open = reopen ? TextStage.Rules.reopening(textKind, saved, true) : TextStage.Rules.opening(textKind, saved, advance);
        // A talk opens in Watch and read or Read (spec 7.2); the next talk of a queue keeps the mode that is up.
        if (TalkStage.TALK.equals(textKind) && (reopen || !advance)) {
            MediaController c = controller;
            MediaItem item = c == null ? null : c.getCurrentMediaItem();
            talkMode = TextStage.Rules.talkOpening(saved, item != null && fromPhone(item), remote());
        }
        switch (open) {
            case TEXT:
                if (stage == Stage.ART) setStage(Stage.TEXT);
                break;
            case COVER:
                if (stage == Stage.TEXT) setStage(Stage.ART);
                break;
            default:
                break;
        }
    }

    /** {@code fromTextStage}: the text stage was up from the previous item (none then says so once). */
    private boolean textFromTextStage;

    /**
     * A verse or paragraph found by search (Starting.EXTRA_BLOCK, spec 10.3): the block the text
     * opens at and plays from once the text of {@link #searchBlockFor} is there; -1 for none.
     * Taken once; a text that does not come drops it.
     */
    private int searchBlock = -1;
    private String searchBlockFor = "";
    /** Armed: the search hit's text is up, so the block plays once its start is known (TextStage.Rules.searchBlockStep). */
    private boolean searchBlockShown;
    /** The search hit's item has been up since the tap: another item after it drops the block. */
    private boolean searchBlockSeen;

    /** Asks for {@code forId}'s text (track-text); the answer is TextStage's. Never on a rotation or a stage switch. */
    private void askText(String forId, boolean fromTextStage) {
        textFromTextStage = fromTextStage;
        final long opened = SystemClock.elapsedRealtime();
        detail(forId, () -> {
            TextStage.Answer answer;
            long parseMs = 0;
            try {
                String reply = media.trackText(forId, 10_000);
                long t0 = SystemClock.elapsedRealtime();
                answer = TextStage.Rules.read(reply);
                parseMs = SystemClock.elapsedRealtime() - t0;
            } catch (Exception unavailable) {
                answer = TextStage.Answer.failed(TextStage.Rules.failWhy(unavailable));
            }
            final TextStage.Answer a = answer;
            final long parsed = parseMs;
            main.post(() -> onTextAnswer(forId, a, parsed, opened));
        });
    }

    private void onTextAnswer(String forId, TextStage.Answer a, long parseMs, long opened) {
        if (!forId.equals(detailFor) || isFinishing()) return;
        long now = SystemClock.elapsedRealtime();
        TextStage.Show show = textStage.onAnswer(forId, a, textFromTextStage, parseMs, now);
        if (show == null) return;
        String word = textStage.detailWord();
        Log.i(TAG, "now playing detail: text " + word);
        note("player.detail", "text", word, "ms", now - opened);
        if (show == TextStage.Show.COVER || show == TextStage.Show.COVER_WITH_SNACK) {
            if (stage == Stage.TEXT) {
                setStage(Stage.ART);
                if (show == TextStage.Show.COVER_WITH_SNACK) snack(TextWords.NONE);
            }
        }
        // A queued anchor home refused: TextStage dropped this phone's anchors for the item; the timing is home's again.
        if (a.anchorRefused && show == TextStage.Show.TEXT) snack(TextWords.ANCHOR_REFUSED);
        render();
        openAtSearchBlock(forId, show);
    }

    /** The search hit's item has its text (or has none: the block is dropped). */
    private void openAtSearchBlock(String forId, TextStage.Show show) {
        if (searchBlock < 0 || !TextIds.leafCanonical(forId).equals(searchBlockFor)) return;
        if (show != TextStage.Show.TEXT) { searchBlock = -1; return; }
        searchBlockShown = true;
        playSearchBlock();
    }

    /**
     * The search hit's block, once its item's text is up and the blocks' starts are known (they
     * need the item's duration): played from its start, washed in the accent, with the seek
     * snackbar whose Undo goes back to where the item started (spec 10.3). Once.
     */
    private void playSearchBlock() {
        if (searchBlock < 0) return;
        String now = textStage.id().isEmpty() ? "" : TextIds.leafCanonical(textStage.id());
        if (!now.isEmpty() && now.equals(searchBlockFor)) searchBlockSeen = true;
        switch (TextStage.Rules.searchBlockStep(searchBlockShown, searchBlockSeen, now, searchBlockFor, textStage.starts() != null, starting != null)) {
            case DROP:
                searchBlock = -1;
                searchBlockShown = searchBlockSeen = false;
                return;
            case PLAY: {
                int block = searchBlock;
                searchBlock = -1;
                searchBlockShown = searchBlockSeen = false;
                if (playFromBlock(block)) textStage.reading().wash(block);
                return;
            }
            default:
                return;
        }
    }

    // ── touch on the text (spec 5.4, 4.4) ─────────────────────────────────────

    /**
     * A tap on a timed block (or Play from here): plays from its start, on this phone or the
     * screen (an absolute seek, P16), with a tick and 6 s of "Playing from about verse 21 · Undo".
     * Undo goes back to the position before the tap while the same item plays.
     */
    private boolean playFromBlock(int block) {
        MediaController c = controller;
        TextModel m = textStage.model();
        long to = TextStage.Rules.seekTarget(textStage.starts(), block);
        String words = TextStage.Rules.seekWords(m, block, textStage.hasLocalAnchors());
        if (c == null || m == null || to < 0 || words == null || !can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) return false;
        final String item = textStage.id();
        final String kind = textStage.kind();
        final String timing = textStage.timingWord();
        final int pct = TextStage.Rules.blockPct(block, m.blocks.size());
        final long before = textStage.positionMs();
        final String where = TextStage.Rules.seekTargetWord(remote());
        seekText(c, to);
        textStage.reading().performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        note("text.seek", "kind", kind, "timing", timing, "blockPct", pct, "target", where, "undone", false);
        Log.i(TAG, "text seek block " + block + " (" + pct + "%) on " + where);
        QueueSnackbar.show(this, words, () -> {
            MediaController cc = controller;
            MediaItem now = cc == null ? null : cc.getCurrentMediaItem();
            long back = TextStage.Rules.undoTarget(item, now == null ? null : now.mediaId, before);
            if (cc == null || back < 0 || !can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) return;
            seekText(cc, back);
            note("text.seek", "kind", kind, "timing", timing, "blockPct", pct, "target", where, "undone", true);
        });
        return true;
    }

    /** A seek from the text: held on this phone until the stream catches up, and the text follows again. */
    private void seekText(MediaController c, long ms) {
        if (!remote()) localSeek.ask(ms);
        c.seekTo(ms);
        clock.reset();
        textStage.follow("seek");
        tickPosition();
    }

    /** Press and hold on a timed block: a sheet titled with its name (spec 5.4). */
    private void blockSheet(int block) {
        TextModel m = textStage.model();
        String title = m == null ? null : m.sheetTitle(block);
        if (title == null || TextStage.Rules.seekTarget(textStage.starts(), block) < 0) return;
        net.kckern.daylight.shellkit.ItemSheet.of(this, "NowPlaying")
                .heading(title, null)
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_play, TextWords.PLAY_FROM_HERE, () -> playFromBlock(block))
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_flag, TextWords.READING_IS_HERE, () -> readingHere(block))
                .row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_copy, TextWords.COPY, () -> copyBlock(block))
                .show();
    }

    /** Copy: the block's words and where they are from, to the clipboard. */
    private void copyBlock(int block) {
        TextModel m = textStage.model();
        String text = m == null ? null : m.copyText(block);
        android.content.ClipboardManager clip = (android.content.ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (text == null || text.isEmpty() || clip == null) { snack(TextWords.COPY_FAILED); return; }
        String label = m.sheetTitle(block);
        try {
            clip.setPrimaryClip(android.content.ClipData.newPlainText(label == null ? TextWords.COPY : label, text));
        } catch (SecurityException denied) {
            Log.w(TAG, "text copy: the clipboard refused (" + denied.getClass().getSimpleName() + ")");
            snack(TextWords.COPY_FAILED);
            return;
        }
        // Android 13 and later confirm a copy themselves.
        if (android.os.Build.VERSION.SDK_INT < 33) snack(TextWords.COPIED);
        note("text.copy", "kind", textStage.kind());
    }

    /**
     * The reading is here (spec 4.4): the anchor applies here at once (the mark moves now), then
     * is posted on the worker. An anchor out of order with the known ones is refused here and
     * never posted. Home's answer decides the words, and a refusal takes the anchor back.
     */
    private void readingHere(int block) {
        TextStage.Made made = textStage.makeAnchor(block);
        if (made == null) return;
        if (!made.accepted) {
            snack(TextWords.ANCHOR_REFUSED);
            note("text.anchor.result", "result", "refused", "why", "order", "local", true);
            Log.i(TAG, "text anchor block " + block + " refused here (out of order)");
            return;
        }
        Log.i(TAG, "text anchor block " + block + " delta " + made.deltaMs);
        Runnable post = () -> {
            TextStage.AnchorReply r;
            try {
                r = TextStage.Rules.anchorReply(media.textAnchor(made.id, made.block, made.positionMs, made.rev, 10_000));
            } catch (net.kckern.daylight.api.PayloadPort.NotReadyException absent) {
                // The request never reached a payload (none attached in time, or the wait was interrupted): nothing will send it
                r = TextStage.Rules.anchorAbsent();
            } catch (Exception unanswered) {
                r = TextStage.Rules.anchorReply(null);   // the payload may still have it: it waits, never refused here
            }
            final TextStage.AnchorReply answer = r;
            main.post(() -> onAnchorReply(made, answer));
        };
        try {
            anchorIo.execute(post);
        } catch (java.util.concurrent.RejectedExecutionException closing) {
            Thread t = new Thread(post, "Daylight-nowplaying-anchor");
            t.setDaemon(true);
            t.start();
        }
    }

    private void onAnchorReply(TextStage.Made made, TextStage.AnchorReply r) {
        textStage.onAnchorReply(made, r);
        note("text.anchor", "kind", made.kind, "deltaMs", made.deltaMs, "sent", r.sent());
        if (r.kind == TextStage.AnchorReply.Kind.NOW) note("text.anchor.result", "result", "ok");
        else if (r.kind == TextStage.AnchorReply.Kind.REFUSED) note("text.anchor.result", "result", "refused", "why", r.why);
        Log.i(TAG, "text anchor block " + made.block + " " + r.kind.name().toLowerCase(java.util.Locale.ROOT) + (r.why.isEmpty() ? "" : " (" + r.why + ")"));
        if (!isFinishing()) snack(r.words());
    }

    /** A short line over the bottom of the screen (shell-kit Snack). */
    private void snack(String words) {
        View host = findViewById(android.R.id.content);
        if (host instanceof FrameLayout && !isFinishing()) net.kckern.daylight.shellkit.Snack.show((FrameLayout) host, theme, words, null, null, 4000);
    }

    /**
     * A stage the person chose ({@code how}: button, badge, cover): for a text item a switch
     * between the text and the cover is remembered for its kind (TextPrefs, stage.text.<kind>).
     */
    private void chooseStage(Stage s, String how) {
        MediaItem item = controller == null ? null : controller.getCurrentMediaItem();
        String kind = NodeItems.textKind(item);
        if (TextStage.Rules.savesChoice(how) && !kind.isEmpty() && (s == Stage.TEXT || (s == Stage.ART && stage == Stage.TEXT))) {
            getSharedPreferences(TextPrefs.PREFS, MODE_PRIVATE).edit()
                    .putString(TextPrefs.stageKey(kind), TextStage.Rules.savedWord(kind, s == Stage.TEXT, talkMode)).apply();
        }
        setStage(s);
    }

    /** One detail question on its own thread, not sent at all when its track is no longer the one shown. */
    private void detail(String forId, Runnable work) {
        try {
            detailIo.execute(() -> { if (forId.equals(detailWant)) work.run(); });
        } catch (java.util.concurrent.RejectedExecutionException closing) { /* the screen is closing */ }
    }

    private interface Call { String run() throws Exception; }

    /** {@code reply} as it came, noting in {@code flag} whether the payload answered it from memory. */
    private static String cachedAnswer(String reply, boolean[] flag) {
        try { flag[0] = new JSONObject(reply).optBoolean("cached", false); } catch (Exception unreadable) { /* not cached */ }
        return reply;
    }

    /** A payload answer, or null when it failed or had none. Missing detail is never an error on screen. */
    private static JSONObject ask(Call call) {
        try {
            JSONObject reply = new JSONObject(call.run());
            return reply.optBoolean("ok", false) && !reply.optBoolean("none", false) ? reply : null;
        } catch (Exception unavailable) {
            Log.i(TAG, "now playing detail unavailable: " + unavailable.getClass().getSimpleName());
            return null;
        }
    }

    // ── the cover ────────────────────────────────────────────────────────────

    /**
     * The picture, in its own shape, its color on the page, and a soft copy of it behind
     * everything. With none, the box says so plainly: a note for an item that has no art,
     * and the target's icon when nothing plays.
     */
    private void renderArtwork(Uri uri, boolean hasItem) {
        boolean video = hasItem && isVideo();
        // A text item with no cover shows the open book (its glyph), not a music note.
        boolean textItem = hasItem && !NodeItems.textKind(controller == null ? null : controller.getCurrentMediaItem()).isEmpty();
        String key = (uri == null ? "" : uri.toString()) + "|" + hasItem + "|" + target + "|" + video + "|" + textItem;
        if (key.equals(shownArtwork)) return;
        shownArtwork = key;
        String url = uri == null ? "" : uri.toString();
        remoteArtRatio = 0f;
        // A cover a list or the Play tab just showed is in memory: it draws in this frame (a
        // smaller copy first when that is all there is), and the full size replaces it.
        Bitmap seen = url.isEmpty() ? null : PlaylistArtwork.cachedAny(url, 900);
        if (seen != null) showArtwork(seen);
        else placeholder(!hasItem ? targetIcon(target)
                : CoverFace.forItem(video, false) == CoverFace.Face.VIDEO_GLYPH ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_video
                : textItem ? R.drawable.daylight_np_text
                : R.drawable.daylight_np_note);
        if (uri == null) { setAccent(CoverColor.NONE, null); return; }
        if (seen != null && PlaylistArtwork.cached(url, 900) == seen) return;
        artIo.execute(() -> {
            Bitmap bitmap = PlaylistArtwork.load(url, 900);
            main.post(() -> {
                if (!key.equals(shownArtwork) || bitmap == null) return;
                showArtwork(bitmap);
            });
        });
    }

    /** The cover in the box, its color on the page and its soft copy behind. Main thread. */
    private void showArtwork(Bitmap bitmap) {
        Bitmap small = Bitmap.createScaledBitmap(bitmap, 32, 32, true);
        int[] px = new int[32 * 32];
        small.getPixels(px, 0, 32, 0, 0, 32, 32);
        int accent = CoverColor.of(px);
        // A tiny copy drawn large and filtered is a blur on every Android version.
        Bitmap soft = Bitmap.createScaledBitmap(bitmap, 12, 12, true);
        art.setImageTintList(null);
        art.setPadding(0, 0, 0, 0);
        // The box is square from the first draw and stays so (no jump when a picture
        // arrives): a square cover fills it; a video's wide still sits letterboxed in it.
        boolean wide = bitmap.getWidth() > bitmap.getHeight() * 1.2f;
        boolean pictureArt = isVideo();
        // A video's art is measured, then shown whole in a frame of its own shape (ArtFrame): never cropped.
        art.setScaleType(pictureArt || wide ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
        if (pictureArt && remote()) {
            remoteArtRatio = ArtFrame.ratio(true, bitmap.getWidth(), bitmap.getHeight());
            artFrame.setRatio(remoteArtRatio);
        }
        art.setImageBitmap(bitmap);
        textStage.transport().setCover(new android.graphics.drawable.BitmapDrawable(getResources(), bitmap));
        setAccent(accent, soft);
    }

    private void placeholder(int icon) {
        textStage.transport().setCover(null);
        art.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        art.setImageResource(icon);
        art.setImageTintList(ColorStateList.valueOf(theme.inkMuted));
        int pad = dp(72);
        art.setPadding(pad, pad, pad, pad);
        artFrame.setRatio(1f);
    }

    private void setAccent(int accent, Bitmap soft) {
        backdrop.setImageBitmap(soft);
        backdrop.setVisibility(soft == null ? View.GONE : View.VISIBLE);
        if (accent == coverAccent) return;
        coverAccent = accent;
        theme = base.withAccent(accent);
        applyTheme();
    }

    // ── the stage: cover, lyrics or queue ────────────────────────────────────

    /**
     * Opens the page a line names: the playing track's album or artist, found from the track's
     * own ids (its info's albumId and artistId). Without them, the search on that name.
     */
    private void lookupLine(TextView line, String kind) {
        if (remote() || line.getVisibility() != View.VISIBLE) return;
        String words = String.valueOf(line.getText()).replaceAll("\\s*\\(\\d{4}\\)\\s*$", "").trim();
        MediaItem item = controller == null ? null : controller.getCurrentMediaItem();
        String cid = item == null ? "" : BrowseActivity.contentIdOf(item.mediaId);
        note("player.lookup", "kind", kind);
        if (cid.isEmpty() || io == null) { if (!words.isEmpty()) BrowseActivity.search(this, words, kind); return; }
        io.execute(() -> {
            JSONObject page = null, artist = null;
            try {
                JSONObject parents = new JSONObject(media.parents(cid, 6000)).optJSONObject("parents");
                page = parents == null ? null : parents.optJSONObject("albums".equals(kind) ? "album" : "artist");
                artist = parents == null ? null : parents.optJSONObject("artist");
            } catch (Exception unreachable) { /* the search on the name instead */ }
            JSONObject p = page;
            // The album's page pages through its artist's albums (the parent's children).
            String pagesIn = "albums".equals(kind) && artist != null ? artist.optString("id", null) : null;
            main.post(() -> {
                if (isFinishing()) return;
                if (p != null && !p.optString("id").isEmpty()) {
                    BrowseActivity.open(this, "level", p.optString("id"), p.optString("kind"), p.optString("title"), "", "", pagesIn);
                } else if (!words.isEmpty()) {
                    BrowseActivity.search(this, words, kind);
                }
            });
        });
    }

    private void setStage(Stage s) {
        if (stage == s) return;
        stage = s;
        crossfade(artFrame, s == Stage.ART);
        crossfade(lyricsView, s == Stage.LYRICS);
        crossfade(queueBox, s == Stage.QUEUE);
        crossfade(textStage.view(), s == Stage.TEXT);
        aaButton.setVisibility(s == Stage.TEXT ? View.VISIBLE : View.GONE);
        syncPictureButton();
        // The queue has the whole stage: the deck gives way to the strip, and comes back when it closes
        // (in two panes the deck stays beside it). The text in one column has its own compact transport.
        QueueChrome chrome = QueueChrome.of(s == Stage.QUEUE, s == Stage.TEXT, twoPane);
        deck.setVisibility(chrome.deck ? View.VISIBLE : View.GONE);
        strip.setVisibility(chrome.strip ? View.VISIBLE : View.GONE);
        if (s == Stage.LYRICS) lyricsCover.setImageDrawable(art.getDrawable());
        crossfade(lyricsCover, s == Stage.LYRICS);
        if (s == Stage.QUEUE) {
            fillQueue();
            scrollQueueToCurrent();
        }
        String word = stageWord(s);
        Log.i(TAG, "now playing stage " + word);
        note("player.stage", "to", word);
        updateKeepScreenOn();
        render();
    }

    /** Shows or hides a stage view with a short fade, so cover and lyrics swap without a jump. */
    private static void crossfade(View v, boolean show) {
        v.animate().cancel();
        if (show) {
            if (v.getVisibility() != View.VISIBLE) { v.setAlpha(0f); v.setVisibility(View.VISIBLE); }
            v.animate().alpha(1f).setDuration(180).start();
        } else if (v.getVisibility() == View.VISIBLE) {
            v.animate().alpha(0f).setDuration(120).withEndAction(() -> { v.setVisibility(View.GONE); v.setAlpha(1f); }).start();
        }
    }

    private void fillQueue() {
        // Chapters of a single-file book use the old list; the queue is QueueStage's.
        boolean chaptersShown = chapterList();
        ((View) queueHeading.getParent()).setVisibility(chaptersShown ? View.VISIBLE : View.GONE);
        queueScroll.setVisibility(chaptersShown ? View.VISIBLE : View.GONE);
        queueStage.view().setVisibility(chaptersShown ? View.GONE : View.VISIBLE);
        if (chaptersShown) { queueList.removeAllViews(); clearButton.setVisibility(View.GONE); fillChapters(); return; }
        queueStage.fill(controller, remote());
    }

    private void scrollQueueToCurrent() {
        if (!chapterList()) { queueStage.scrollToNow(); return; }
        int current = chapterList() && controller != null ? chapters.indexAt(controller.getCurrentPosition())
                : controller == null ? 0 : controller.getCurrentMediaItemIndex();
        queueScroll.post(() -> {
            View row = queueList.getChildAt(Math.max(0, current - 1));
            if (row != null) queueScroll.scrollTo(0, row.getTop());
        });
    }

    // ── chapters ─────────────────────────────────────────────────────────────

    /** A single-file book with chapters: the queue's place shows its chapters instead. */
    private boolean chapterList() {
        MediaController c = controller;
        return !chapters.isEmpty() && c != null && c.getMediaItemCount() == 1 && !remote();
    }

    /** Next / Previous by chapter for a chaptered book; false when there is no chapter to go to. */
    private boolean chapterSkip(boolean forward) {
        MediaController c = controller;
        if (chapters.isEmpty() || c == null || remote()) return false;
        long pos = c.getCurrentPosition();
        long target = forward ? chapters.nextStart(pos) : chapters.previousTarget(pos);
        if (target < 0) return false;
        c.seekTo(target);
        Log.i(TAG, "chapter " + (forward ? "next" : "previous") + ": " + (chapters.indexAt(pos) + 1) + " -> " + (chapters.indexAt(target) + 1));
        note(forward ? "chapter.next" : "chapter.prev", "to", chapters.indexAt(target) + 1);
        return true;
    }

    private ChapterRailView rail;

    /** A tap on the chapter rail: that chapter's start, with a tick (the view gave it). */
    private void railTo(int chapter) {
        MediaController c = controller;
        if (c == null || chapter < 0 || chapter >= chapters.count() || !can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) return;
        note("player.chapter-rail", "to", chapter, "of", chapters.count());
        c.seekTo(chapters.starts[chapter]);
        clock.reset();
        tickPosition();
    }

    /** The rail keeps its place for any long item on this phone (nothing jumps), drawn only in chapter mode. */
    private void railFor(boolean chapterMode, int at) {
        if (rail == null) return;
        if (chapterMode && !chapters.isEmpty() && !remote()) {
            rail.setState(chapters.count(), at);
            rail.setVisibility(View.VISIBLE);
        } else {
            rail.setVisibility(longForm() && !remote() ? View.INVISIBLE : View.GONE);
        }
    }

    /** The chapter line and the seek bar's ticks; the line is reserved for any long item so nothing jumps. */
    private void renderChapters(long position, long durationMs, float speed) {
        if (chapterLine == null) return;
        if (chapters.isEmpty() || remote()) {
            railFor(false, -1);
            if (!chapterName.isEmpty()) { chapterName = ""; renderNames(); }
            chapterLine.setText("");
            chapterLine.setVisibility(longForm() && !remote() ? View.INVISIBLE : View.GONE);
            wave.setMarks(null, -1, 0);
            wave.setSpan(0f, 1f, null);
            return;
        }
        // The bar's span (§12d): the current chapter by default, or the whole book (⋮ Progress bar).
        BarScope.Mode mode = barMode();
        BarScope.Span span = barSpan(position, durationMs);
        if (durationMs > 0) {
            float[] band = !span.chapterMode && span.chapter >= 0
                    ? new float[] { chapters.starts[span.chapter] / (float) durationMs, Math.min(1f, chapters.ends[span.chapter] / (float) durationMs) } : null;
            wave.setSpan(span.startFraction(durationMs), span.endFraction(durationMs), band);
        }
        String line = span.chapterMode ? BarScope.line(BarScope.word(chapters.titles), span, position, durationMs, speed) : chapters.line(position, speed);
        if (!line.contentEquals(chapterLine.getText())) {
            chapterLine.setText(line);
            chapterLine.setContentDescription(line + ". Opens the chapters");
        }
        chapterLine.setVisibility(View.VISIBLE);
        // The title line takes a chapter's own name; a bare number ("Chapter 4") is already the chapter line's.
        String nowChapter = chapters.nameOf(chapters.indexAt(position));
        if (!nowChapter.equals(chapterName)) { chapterName = nowChapter; renderNames(); }
        // The mini player's second line on every screen: the chapter, while this book plays.
        NowPlayingNote.detail(LOCAL, chapters.subtitle(position));
        int at = chapters.indexAt(position);
        railFor(span.chapterMode, at);
        float[] notches = BarScope.notches(chapters.marks(durationMs), wave.getWidth() - wave.getPaddingLeft() - wave.getPaddingRight(),
                getResources().getDisplayMetrics().density, mode);
        wave.setMarks(notches, notches.length == 0 ? -1 : at - 1, theme.inkMuted);
        if (stage == Stage.QUEUE && chapterList() && at != listedChapter) fillQueue();
    }

    /** The chapter list: number, name, length; the current one marked; a tap goes to its start. */
    private void fillChapters() {
        MediaController c = controller;
        int current = c == null ? 0 : chapters.indexAt(c.getCurrentPosition());
        listedChapter = current;
        clearButton.setVisibility(View.GONE);
        queueHeading.setText("Chapters · " + chapters.count());
        for (int i = 0; i < chapters.count(); i++) {
            final int index = i;
            boolean now = i == current;
            // A flat one-line ListItem: the number leading, the name, the length trailing; a numbered
            // list stays at 48 dp a line (as Browse's parts do), the current one in the accent.
            TextView num = theme.text(this, String.valueOf(i + 1), Type.LABEL, now ? theme.primary : theme.inkMuted, now);
            num.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            String name = chapters.nameOf(i);
            ListItem row = new ListItem(this, theme).leading(num, 32).headline(name.isEmpty() ? "Chapter " + (i + 1) : name)
                    .trailing(theme.text(this, chapters.lengthOf(i), Type.LABEL, theme.inkMuted, false));
            theme.style(row.headlineView(), Type.BODY, now ? theme.primary : theme.ink, now);
            row.setMinimumHeight(dp(48));
            row.describe((now ? "Playing: " : "Go to ") + (name.isEmpty() ? "chapter " + (i + 1) : name));
            UiTelemetry.tag(row, "chapters.row");
            row.setOnClickListener(v -> {
                if (controller == null) return;
                controller.seekTo(chapters.starts[index]);
                note("chapters.row", "to", index + 1);
                clock.reset();
            });
            queueList.addView(row, new LinearLayout.LayoutParams(-1, -2));
        }
    }

    // ── an idle or off screen: what to start there, or a way out ─────────────

    /**
     * A screen with nothing on it is a place to start something, not a status to read:
     * Continue listening and your playlists, each started there with one tap, and its own
     * menu through the D-pad. An off screen offers this phone instead. "" hides it.
     */
    private void showStart(String mode) {
        String key = mode.isEmpty() ? "" : mode + ":" + target;
        if (key.equals(startShownFor)) return;
        startShownFor = key;
        boolean on = !mode.isEmpty();
        crossfade(startBox, on);
        crossfade(artFrame, !on && stage == Stage.ART);
        if (!on) return;
        startList.removeAllViews();
        note("player.start-panel", "mode", mode);
        if (mode.equals("share-failed") && starting != null) {
            showShareFailureRows(starting);
            return;
        }
        if (mode.equals("off")) {
            startList.addView(startRow(R.drawable.daylight_np_cast, "Play on this phone instead",
                    "Pick another player, or turn " + targetName + " on", "start.local", () -> switchTo(LOCAL, "This phone", null), null));
            startList.addView(startRow(R.drawable.daylight_np_cast, "Play on another screen", null, "start.targets", this::openTargets, null));
            return;
        }
        boolean here = mode.equals("here");
        net.kckern.daylight.shellkit.DrivingRadioSettings radio = new net.kckern.daylight.shellkit.DrivingRadioSettings(this);
        if (here) {
            // This phone, nothing loaded: what played last first, one tap to carry on.
            String[] last = radio.last();
            if (last != null && !last[0].isEmpty()) {
                String what = last[1].isEmpty() ? "what played last" : last[1];
                // A video with no cover shows the video glyph (CoverFace), never a blank tile.
                int glyph = CoverFace.forItem(radio.lastWasVideo(), !last[3].isEmpty()) == CoverFace.Face.VIDEO_GLYPH
                        ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_video : 0;
                startList.addView(startRow(glyph, "Resume " + what, last[2], "start.resume",
                        () -> playHereNow(last[0], false, last[1], last[2], last[3], radio.lastWasLong()), last[3]));
            }
        }
        String cached = getSharedPreferences("daylight.home", MODE_PRIVATE).getString("continue", "");
        try {
            JSONArray items = cached.isEmpty() ? new JSONArray() : new JSONArray(cached);
            if (items.length() > 0) startList.addView(startHeading("Continue listening"));
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String mediaId = item.optString("id"), id = contentOf(mediaId), title = item.optString("title");
                if (id.isEmpty()) continue;
                startList.addView(startRow(0, title, item.optString("subtitle"), "start.continue",
                        () -> {
                            // Continue listening is long audio only: a book's frame from the first draw.
                            if (here) playHereNow(mediaId, false, title, item.optString("subtitle"), item.optString("art"), true);
                            else startOnScreen("play", id, false, title, item.optString("art"), true);
                        }, item.optString("art")));
            }
        } catch (Exception unreadable) { /* the Play tab fills this cache; without it the list is shorter */ }
        java.util.List<net.kckern.daylight.shellkit.DrivingRadioSettings.Staple> mine = radio.staged();
        if (!mine.isEmpty()) startList.addView(startHeading("Your playlists"));
        for (net.kckern.daylight.shellkit.DrivingRadioSettings.Staple p : mine) {
            String id = contentOf(p.id);
            startList.addView(startRow(0, p.title, null, "start.playlist",
                    () -> {
                        if (here) playHereNow("c:" + id, true, p.title, "", p.art, false);
                        else startOnScreen("queue", id, true, p.title, p.art, false);
                    }, p.art));
        }
        if (here) {
            startList.addView(startHeading("Or"));
            startList.addView(startRow(R.drawable.daylight_np_cast, "Play on a screen", "Pick one of the household's screens",
                    "start.targets", this::openTargets, null));
            return;
        }
        if (!padHere()) return;
        startList.addView(startHeading("Or"));
        startList.addView(startRow(R.drawable.daylight_np_dpad, "Browse on " + targetName,
                "Its own menu, with the phone as the remote", "start.browse", () -> showPad(true), null));
    }

    /** The start panel's covers: a two-line item's 56 dp image (M3; Browse's rows). */
    private static final int START_COVER_DP = 56;

    private static String contentOf(String mediaId) {
        return mediaId != null && mediaId.startsWith("c:") ? mediaId.substring(2) : mediaId == null ? "" : mediaId;
    }

    /** A section heading over the start panel's rows, its words over the rows' words. */
    private TextView startHeading(String words) {
        TextView h = theme.text(this, words, Type.LABEL, theme.inkMuted, true);
        h.setPaddingRelative(dp(ListItem.FLAT_INSET_DP), dp(Space.L), dp(ListItem.FLAT_INSET_DP), dp(Space.XS));
        if (android.os.Build.VERSION.SDK_INT >= 28) h.setAccessibilityHeading(true);   // API 28+; minSdk is 26
        return h;
    }

    /** A start panel row: M3's two-line list item with a 56 dp cover (or the action's icon on a tile). */
    private View startRow(int icon, String title, String sub, String tag, Runnable tap, String art) {
        ImageView cover = new ImageView(this);
        cover.setScaleType(icon != 0 ? ImageView.ScaleType.CENTER_INSIDE : ImageView.ScaleType.CENTER_CROP);
        cover.setClipToOutline(true);
        cover.setBackground(theme.round(theme.surfaceVariant, DaylightTheme.Radius.SMALL));
        if (icon != 0) {
            cover.setImageResource(icon);
            cover.setImageTintList(ColorStateList.valueOf(theme.ink));
            cover.setPadding(dp(Space.L), dp(Space.L), dp(Space.L), dp(Space.L));
        }
        ListItem row = new ListItem(this, theme).leading(cover, START_COVER_DP).headline(title);
        Bitmap seenCover = art == null || art.isEmpty() ? null : PlaylistArtwork.cached(art, 144);
        if (seenCover != null) cover.setImageBitmap(seenCover);
        else if (art != null && !art.isEmpty() && io != null) io.execute(() -> {
            Bitmap b = net.kckern.daylight.shellkit.PlaylistArtwork.load(art, 144);
            if (b != null) main.post(() -> cover.setImageBitmap(b));
        });
        if (!TextUtils.isEmpty(sub)) row.supporting(sub, 1);
        row.describe(title);
        UiTelemetry.tag(row, tag);
        row.setOnClickListener(v -> tap.run());
        return row;
    }

    /** One tap starts it on this phone, from the idle panel: shown as starting at once, played on this controller. */
    private void playHereNow(String mediaId, boolean shuffle, String title, String subtitle, String art, boolean longForm) {
        if (remote() || mediaId == null || mediaId.isEmpty()) return;
        note("player.start", "how", "here");
        Starting s = new Starting(LOCAL, mediaId, title, subtitle, art, SystemClock.elapsedRealtime());
        s.longForm = longForm;
        s.giveUpMs = PlayBudget.giveUpMs(PayloadReady.now(PayloadMedia.PORT).ready());
        starting = s;
        main.postDelayed(this::render, Starting.SLOW_MS + 50);
        main.postDelayed(this::render, s.giveUpMs + 50);
        playId = mediaId;
        playShuffle = shuffle;
        playVideo = false;
        playAt = -1;
        playPaused = false;
        playPending();
        render();
    }

    /** One tap starts it on the screen (the web's Play on); the player then follows what the screen does. */
    private void startOnScreen(String how, String contentId, boolean shuffle, String title, String art, boolean longForm) {
        final String device = target, name = targetName;
        final Starting mine = new Starting(device, "", title, "", art, SystemClock.elapsedRealtime());
        mine.longForm = longForm;
        // One budget: the command's wait and the Starting give-up are the same number, so
        // the answer (or its absence) is in before the screen says it failed.
        mine.giveUpMs = PlayBudget.SCREEN_MS + 1_000;
        starting = mine;
        frame = null;
        main.postDelayed(this::render, Starting.SLOW_MS + 50);
        main.postDelayed(this::render, mine.giveUpMs + 50);
        render();
        note("player.start", "how", how);
        startIo.execute(() -> {
            String line;
            try {
                JSONObject request = ScreenCommands.load(device, how, contentId, shuffle);
                JSONObject reply = new JSONObject(media.screenCommand(request, PlayBudget.SCREEN_MS));
                boolean ok = reply.optBoolean("accepted", false);
                line = startLine(reply, name);
                if (!ok) Log.w(TAG, "start on screen refused " + reply.optInt("status") + " " + reply.optString("code")
                        + (reply.optString("refusal", "").isEmpty() ? "" : " " + reply.optString("refusal")));
            } catch (Exception failed) {
                line = "Can't reach home";
                Log.w(TAG, "start on screen failed", failed);
            }
            String said = line;
            main.post(() -> {
                if (!device.equals(target)) return;
                // A late accept: the failure already shown for this start was wrong; take it back.
                if (said.isEmpty() && failedStart != null && failedStart.title.equals(mine.title)) failedStart = null;
                if (!said.isEmpty() && starting == mine) starting = null;   // refused: say why instead of "Starting…"
                volumeLine = said;
                render();
                if (!said.isEmpty()) main.postDelayed(() -> { if (said.equals(volumeLine)) { volumeLine = ""; render(); } }, 6000);
            });
        });
    }

    /** The widget start being checked or offered (SpeakerBusy.Gate): a second tap of it sends nothing more. */
    private final SpeakerBusy.Gate speakerStart = new SpeakerBusy.Gate();
    /** The offer on show for the held start (shows it again), or null. */
    private Runnable speakerOffer;
    /** The offer went untaken for its time: the next tap is a new start. */
    private final Runnable speakerOfferExpired = () -> {
        speakerOffer = null;
        speakerStart.done();
        Log.i(TAG, "start on speaker: offer expired untaken");
    };

    /**
     * A playlist widget's start on a speaker (SpeakerBusy): the list shows starting ("Checking
     * Bedroom Bulb Speaker…") while the speaker's session is read, for at most SpeakerBusy.READ_MS.
     * A free speaker gets the start; a busy one, or a read that did not answer, gets nothing
     * sent and an offer to start it anyway; home unreachable says so. Nothing is sent when this
     * screen closed, stopped or moved to another target while reading. The read and the load
     * are two requests, so a start from elsewhere in between is replaced like any Play on.
     */
    private void startUnlessBusy(String listId, boolean shuffle, String title, String art, boolean longForm) {
        final String device = target, name = targetName;
        long now = SystemClock.elapsedRealtime();
        if (!speakerStart.admit(device, listId, now)) {
            // The same tap again: its offer comes back to the front; while still checking, nothing more.
            if (speakerOffer != null) speakerOffer.run();
            note("player.start-repeat", "offer", speakerOffer != null);
            Log.i(TAG, "start on speaker " + device + ": repeat tap" + (speakerOffer != null ? ", offer shown again" : " dropped"));
            return;
        }
        speakerOffer = null;
        main.removeCallbacks(speakerOfferExpired);
        final Starting checking = new Starting(device, "", title, "", art, now);
        checking.longForm = longForm;
        checking.live(SpeakerBusy.checking(name));
        checking.giveUpMs = SpeakerBusy.READ_MS + 1_000;
        starting = checking;
        frame = null;
        render();
        startIo.execute(() -> {
            ScreenSnapshot snap = null;
            try {
                snap = ScreenSnapshot.parse(new JSONObject(media.screenSession(device, SpeakerBusy.READ_MS)));
            } catch (Exception unread) {
                Log.w(TAG, "start on speaker " + device + ": session read failed: " + unread.getClass().getSimpleName());
            }
            SpeakerBusy.Decision decision = SpeakerBusy.decide(snap);
            Log.i(TAG, "start on speaker " + device + ": " + decision);
            main.post(() -> {
                if (starting == checking) starting = null;
                if (!SpeakerBusy.mayAct(isFinishing() || isDestroyed(), started, device, target)) {
                    speakerStart.done();
                    Log.i(TAG, "start on speaker " + device + ": not sent, the screen closed while checking");
                    return;
                }
                java.util.concurrent.atomic.AtomicBoolean sent = new java.util.concurrent.atomic.AtomicBoolean();
                Runnable send = () -> {
                    if (!sent.compareAndSet(false, true)) return;
                    main.removeCallbacks(speakerOfferExpired);
                    speakerOffer = null;
                    speakerStart.done();
                    NowPlayingNote.starting(device, name, title, "", art, SystemClock.elapsedRealtime(), "c:" + listId);
                    startOnScreen("queue", listId, shuffle, title, art, longForm);
                };
                switch (decision) {
                    case SEND:
                        send.run();
                        return;
                    case UNREACHABLE:
                        speakerStart.done();
                        volumeLine = "Can't reach home";
                        render();
                        main.removeCallbacks(clearVolumeLine);
                        main.postDelayed(clearVolumeLine, 6000);
                        return;
                    default: {
                        note("player.start-offered", "why", decision == SpeakerBusy.Decision.OFFER_BUSY ? "busy" : "unchecked");
                        render();
                        View host = findViewById(android.R.id.content);
                        if (!(host instanceof FrameLayout)) { speakerStart.done(); return; }
                        speakerStart.hold();
                        // Shown now, and again (its time restarted) when the same widget is tapped while it is up.
                        speakerOffer = () -> {
                            net.kckern.daylight.shellkit.Snack.show((FrameLayout) host, theme, SpeakerBusy.line(decision, name),
                                    SpeakerBusy.action(decision, title), () -> {
                                        if (!SpeakerBusy.mayAct(isFinishing() || isDestroyed(), started, device, target)) {
                                            speakerOfferExpired.run();
                                            return;
                                        }
                                        note("player.start-offer-taken");
                                        send.run();
                                    }, SpeakerBusy.OFFER_MS);
                            main.removeCallbacks(speakerOfferExpired);
                            main.postDelayed(speakerOfferExpired, SpeakerBusy.OFFER_MS + 300);
                        };
                        speakerOffer.run();
                    }
                }
            });
        });
    }

    /**
     * What a start on a screen says when it did not take: "" when accepted; the load's own sentence when the
     * backend gave one (a hub speaker's refusal says why); else "has not answered yet" or "could not start it".
     */
    static String startLine(JSONObject reply, String name) {
        if (reply.optBoolean("accepted", false)) return "";
        if ("no_answer".equals(reply.optString("code"))) return name + " has not answered yet";
        String said = ScreenPlayer.sentence(reply);
        return said.isEmpty() ? name + " could not start it" : said;
    }

    // ── targets, menus ───────────────────────────────────────────────────────

    /** The target button: which player this screen drives. */
    private void renderTargets() {
        targetIcon.setImageResource(targetIcon(target));
        targetLabel.setText(remote() ? targetName : "This phone");
    }

    /** Pick a player: this phone and every screen, the current one checked (Jellyfin's "Play On"). */
    private void openTargets() {
        if (screens.isEmpty() || !screensProblem.isEmpty()) loadScreens();
        List<TargetPicker.Target> targets = new ArrayList<>();
        targets.add(new TargetPicker.Target(LOCAL, "This phone", ""));
        for (Screen s : screens) targets.add(new TargetPicker.Target(s.id, s.name, s.type));
        // Not loaded yet: the screens the phone home last saw; each row's own check tells if it is there.
        if (screens.isEmpty()) targets.addAll(cachedScreens(getSharedPreferences("daylight.home", MODE_PRIVATE).getString("screens", "")));
        TargetPicker.show(this, base, targets, target, screens.isEmpty() ? "" : screensProblem, media, main,
                (id, label, snapshot) -> {
                    // After a failed share the pick is where to try it again, not a switch of this screen.
                    if (starting != null && starting.shareFailed() && share != null) {
                        shareMoveName = label;
                        retryShare(LOCAL.equals(id) ? "phone" : id);
                        return;
                    }
                    if (id.equals(target)) return;
                    // This phone to a screen while it plays: the screen gets the source; this queue stays, paused.
                    if (!remote() && !LOCAL.equals(id)) QueueVerbs.handOff(this, id, media);
                    // A screen's text item to This phone: it goes on here from the screen's place (spec 7.7).
                    Runnable back = remote() && LOCAL.equals(id) ? handBack() : null;
                    switchTo(id, label, snapshot);
                    if (back != null) back.run();
                });
    }

    /**
     * Read before leaving a screen for This phone: when the screen has a text item, the hand-back that plays it
     * here at the screen's position (a talk in Watch and read, TalkStage.opening with no screen; spec 7.7). A
     * playing screen is paused first, as a move to a screen pauses this phone, and the phone starts only once the
     * screen took the pause; refused or unanswered (a speaker another phone controls), nothing starts here and the
     * screen's own sentence says why. A paused screen's item starts here paused at its place. Null for anything else.
     */
    private Runnable handBack() {
        MediaController c = controller;
        MediaItem item = c == null || !c.isConnected() || c.getMediaItemCount() == 0 ? null : c.getCurrentMediaItem();
        String kind = NodeItems.textKind(item);
        String playIdHere = TextStage.Rules.handBackId(item == null ? null : item.mediaId, kind);
        if (playIdHere == null) return null;
        long duration = c.getDuration() == C.TIME_UNSET ? 0 : c.getDuration();
        final long at = TextStage.Rules.handBackAt(c.getCurrentPosition(), duration);
        final boolean screenPlays = c.getPlayWhenReady();
        final boolean canPause = can(Player.COMMAND_PLAY_PAUSE);
        final String device = target, name = targetName;
        MediaMetadata meta = item.mediaMetadata;
        final String title = meta.title == null ? "" : meta.title.toString();
        final String art = meta.artworkUri == null ? "" : meta.artworkUri.toString();
        final boolean longForm = CarControls.longForm(false, kind, "", duration);
        Log.i(TAG, "hand back a " + kind + " from " + device + " at " + at + " ms" + (screenPlays ? "" : ", paused"));
        return () -> {
            if (!screenPlays) {
                note("player.hand-back", "kind", kind, "atMs", at, "screenPlayed", false, "result", "started");
                playHereAt(playIdHere, title, art, longForm, kind, at, true);
                return;
            }
            if (!canPause) {
                handBackRefused(kind, at, "Could not send that to " + name);
                return;
            }
            // The pause may take up to PlayBudget.SCREEN_MS: a start the person makes here meanwhile (a new Starting
            // or a waiting playId: a tap in Now playing or in browse) stands. Known limit: a real recreate (font,
            // locale, density, process death) inside that window drops the ack, leaving the screen paused and
            // nothing playing here; one tap recovers.
            final long madeThen = Starting.made();
            final String playIdThen = playId;
            io.execute(() -> {
                JSONObject reply;
                try {
                    reply = new JSONObject(media.screenCommand(ScreenCommands.playWhenReady(device, false), PlayBudget.SCREEN_MS));
                } catch (Exception failed) {
                    Log.w(TAG, "hand back: pausing " + device + " failed: " + failed.getClass().getSimpleName());
                    reply = null;
                }
                String refusal = TextStage.Rules.handBackRefusal(reply, name);
                main.post(() -> {
                    // Gone meanwhile, or the person picked a screen again: nothing starts here.
                    if (remote() || isFinishing() || isDestroyed()) {
                        Log.i(TAG, "hand back: not started, this screen moved on while " + device + " answered");
                        return;
                    }
                    if (refusal != null) { handBackRefused(kind, at, refusal); return; }
                    if (!TextStage.Rules.handBackStands(madeThen, playIdThen, Starting.made(), playId)) {
                        note("player.hand-back", "kind", kind, "atMs", at, "screenPlayed", true, "screenPaused", "taken", "result", "superseded");
                        Log.i(TAG, "hand back: not started, a start was made here while " + device + " answered");
                        return;
                    }
                    note("player.hand-back", "kind", kind, "atMs", at, "screenPlayed", true, "screenPaused", "taken", "result", "started");
                    playHereAt(playIdHere, title, art, longForm, kind, at, false);
                });
            });
        };
    }

    /** The screen did not take the hand-back's pause: nothing starts here, and its own words say why. */
    private void handBackRefused(String kind, long at, String words) {
        note("player.hand-back", "kind", kind, "atMs", at, "screenPlayed", true, "screenPaused", "refused", "result", "refused");
        Log.i(TAG, "hand back refused: not started here");
        snack(words);
    }

    /** {@link #playHereNow} at a place: a text item handed back from a screen, opened on its text stage; {@code paused}: left paused there. */
    private void playHereAt(String mediaId, String title, String art, boolean longForm, String textKind, long at, boolean paused) {
        if (remote() || mediaId == null || mediaId.isEmpty()) return;
        note("player.start", "how", "hand-back");
        Starting s = new Starting(LOCAL, mediaId, title, "", art, SystemClock.elapsedRealtime()).withTextKind(textKind);
        s.longForm = longForm;
        s.giveUpMs = PlayBudget.giveUpMs(PayloadReady.now(PayloadMedia.PORT).ready());
        starting = s;
        main.postDelayed(this::render, Starting.SLOW_MS + 50);
        main.postDelayed(this::render, s.giveUpMs + 50);
        playId = mediaId;
        playShuffle = false;
        playVideo = false;
        playAt = at;
        playPaused = paused;
        playPending();
        render();
    }

    /** The phone home's cached screens list ({id, name, type} rows) as picker targets. */
    static List<TargetPicker.Target> cachedScreens(String json) {
        List<TargetPicker.Target> out = new ArrayList<>();
        try {
            JSONArray items = json == null || json.isEmpty() ? new JSONArray() : new JSONArray(json);
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o == null || o.optString("id").isEmpty()) continue;
                out.add(new TargetPicker.Target(o.optString("id"), o.optString("name", o.optString("id")), o.optString("type")));
            }
        } catch (Exception unreadable) { /* none */ }
        return out;
    }

    /** ⋮: the item sheet (D17), headed by what plays now. */
    private void openMore() {
        boolean any = controller != null && controller.getMediaItemCount() > 0;
        MediaItem current = controller == null ? null : controller.getCurrentMediaItem();
        androidx.media3.common.MediaMetadata md = controller == null ? null : controller.getMediaMetadata();
        String name = md != null && md.title != null ? md.title.toString() : "";
        String by = md != null && md.artist != null ? md.artist.toString() : "";
        String cover = md != null && md.artworkUri != null ? md.artworkUri.toString() : "";
        org.json.JSONObject kept = !remote() && current != null && !current.mediaId.isEmpty() ? KeepStore.get(this).keptHolding(current.mediaId) : null;
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "NowPlaying")
                .item(cover, CoverFace.glyphKind(isVideo(), longForm() ? net.kckern.daylight.shellkit.CoverGlyph.Kind.BOOK : net.kckern.daylight.shellkit.CoverGlyph.Kind.TRACK),
                        name, remote() ? "On " + targetName : by, kept == null ? "" : net.kckern.daylight.shellkit.KeptIndex.describeNow(kept));
        if (!remote() && (any || SleepTimer.isSet())) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_timer, "Sleep timer", SleepTimer.isSet() ? SleepTimer.describeNow() : "", this::chooseSleep);
        if (stage == Stage.TEXT) sheet.row(R.drawable.daylight_np_text, "Text size", "", () -> textStage.showSizes(null));
        if (!remote() && !chapters.isEmpty()) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_progress_bar, "Progress bar",
                barMode() == BarScope.Mode.BOOK ? "Whole book" : "Chapter", this::chooseBarMode);
        // Keep on this phone: the collection now playing (its list, or the track's album).
        // A video is never kept (it streams from home): no Keep row, and nothing that says why.
        if (!remote() && current != null && !current.mediaId.isEmpty() && MediaKind.keepable(kind())) {
            if (kept == null) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_download, "Keep on this phone", () -> keepHere(current));
            else {
                if (net.kckern.daylight.shellkit.KeptIndex.retryable(kept)) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_replay, "Retry", () -> {
                    note("download.retry.tap");
                    KeepStore.get(this).retry(kept.optString("contentId"), this::say);
                });
                sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_on_phone, "On this phone", net.kckern.daylight.shellkit.KeptIndex.describeNow(kept), () -> DownloadsActivity.open(this));
            }
        }
        // Crossfade between songs: this phone's player only (a screen decides its own).
        if (!remote() && MediaKind.controls(kind()).crossfade)
            sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_tune, "Crossfade", crossfadeLabel(crossfadeSeconds()), this::chooseCrossfade);
        if (can(Player.COMMAND_STOP) && any) sheet.row(net.kckern.daylight.shellkit.R.drawable.daylight_ic_stop, remote() ? "Stop on " + targetName : "Stop", this::stop);
        if (can(Player.COMMAND_CHANGE_MEDIA_ITEMS) && any) sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_clear_all, "Clear queue", this::confirmClear);
        if (kept != null) sheet.destructive(net.kckern.daylight.shellkit.R.drawable.daylight_ic_delete, "Remove from this phone", () -> {
            note("download.remove.tap");
            KeepStore.get(this).remove(kept.optString("contentId"), this::say);
        });
        sheet.show();
    }

    /** Keeps the collection {@code item} belongs to: its household list when it came from one, its album otherwise. */
    private void keepHere(MediaItem item) {
        if (item == null || !KeepRules.mayKeep(NodeItems.isVideo(item))) return;
        String list = NodeItems.listId(item);
        String id = list.contains(":") ? "c:" + list : "p:" + item.mediaId;
        note("download.keep.tap", "fromList", !list.isEmpty());
        CharSequence named = item.mediaMetadata.albumTitle != null ? item.mediaMetadata.albumTitle : item.mediaMetadata.title;
        // A chapter, a talk, a poem or a hymn: the item or its book, conference or collection (readalong spec 6.1, 12).
        String textKind = NodeItems.textKind(item);
        if (!textKind.isEmpty()) {
            String title = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
            String album = item.mediaMetadata.albumTitle == null ? "" : item.mediaMetadata.albumTitle.toString();
            Uri art = item.mediaMetadata.artworkUri;
            KeepFlow.chooseText(this, item.mediaId, title, textKind, KeepChoices.textWhole(textKind, item.mediaId, list),
                    KeepChoices.textWholeName(textKind, title, album), list, art == null ? "" : art.toString());
            return;
        }
        if (longForm()) { KeepFlow.start(this, id, named == null ? "" : named.toString()); return; }
        // Music: this track, or its album (or the playlist it plays from), and mobile data this time when held to Wi-Fi.
        CharSequence track = item.mediaMetadata.title;
        Uri cover = item.mediaMetadata.artworkUri;
        KeepFlow.choose(this, "p:" + item.mediaId, track == null ? "" : track.toString(), named == null ? "" : named.toString(),
                "track", list.contains(":") ? list : "", cover == null ? "" : cover.toString());
    }


    private void say(String line) {
        if (isFinishing() || isDestroyed()) return;
        android.widget.Toast.makeText(this, line, android.widget.Toast.LENGTH_LONG).show();
    }

    /**
     * The speed for long items in the speed sheet (D19) over the speed button: it applies as
     * it moves. The session keeps the choice for this collection and as the default for long
     * items not set yet; music stays 1x.
     */
    private void chooseSpeed() {
        if (controller == null) return;
        closeSpeedSheet();
        SpeedSheet sheet = SpeedSheet.show(this, speedButton, controller.getPlaybackParameters().speed, speedScope(), s -> {
            if (controller == null) return;
            controller.setPlaybackSpeed(s);
            note("player.speed", "speed", s);
            main.postDelayed(this::render, 150);
        });
        speedSheet = sheet;
        sheet.onClose(() -> { if (speedSheet == sheet) speedSheet = null; });
    }

    /** What the session remembers the speed for: nothing on a screen (it keeps no speed memory), else the video or the book. */
    private SpeedSteps.Scope speedScope() {
        if (remote()) return SpeedSteps.Scope.NONE;
        if (isVideo()) return SpeedSteps.Scope.VIDEO;
        return longForm() ? SpeedSteps.Scope.BOOK : SpeedSteps.Scope.NONE;
    }

    /**
     * An open speed sheet shows the speed of the player and item it opened on; when either changes
     * (another target, the next item) it closes rather than show a value that is no longer playing.
     */
    private void closeSpeedSheet() {
        SpeedSheet s = speedSheet;
        speedSheet = null;
        if (s != null) s.dismiss();
    }

    /** The speed sheet open now, if any (closed when the player or item changes). */
    private SpeedSheet speedSheet;

    private static final int[] SLEEP_MINUTES = { 0, 15, 30, 45, 60, SleepTimer.END_OF_ITEM };

    /** Pause later: in N minutes or at the end of this item. Set in the phone's session, so it holds with the screen closed. */
    private int crossfadeSeconds() {
        android.content.SharedPreferences p = getSharedPreferences(CrossfadeEngine.PREFS, MODE_PRIVATE);
        Integer chosen = p.contains(CrossfadeEngine.KEY_CHOSEN) ? p.getInt(CrossfadeEngine.KEY_CHOSEN, Crossfade.DEFAULT_SEC) : null;
        Integer deviceDefault = p.contains(CrossfadeEngine.KEY_DEFAULT) ? p.getInt(CrossfadeEngine.KEY_DEFAULT, Crossfade.DEFAULT_SEC) : null;
        return Crossfade.seconds(chosen, deviceDefault);
    }

    private static String crossfadeLabel(int seconds) {
        return seconds <= 0 ? "Off" : seconds + " s";
    }

    /** Off or a length; kept on this phone and wins over the household default. Songs only, never books. */
    private void chooseCrossfade() {
        // A choice among lengths is a sheet (the design system: a bottom sheet on a phone, a dialog
        // on a wide window), the chosen one checked as the Progress bar sheet does.
        int now = crossfadeSeconds();
        net.kckern.daylight.shellkit.ItemSheet sheet = net.kckern.daylight.shellkit.ItemSheet.of(this, "NowPlaying")
                .heading("Crossfade between songs", "Kept on this phone");
        for (int choice : Crossfade.CHOICES) {
            final int sec = choice;
            sheet.row(sec == now ? net.kckern.daylight.shellkit.R.drawable.daylight_ic_check : net.kckern.daylight.shellkit.R.drawable.daylight_ic_tune,
                    crossfadeLabel(sec), sec == now ? "Chosen" : null, () -> {
                        getSharedPreferences(CrossfadeEngine.PREFS, MODE_PRIVATE).edit().putInt(CrossfadeEngine.KEY_CHOSEN, sec).apply();
                        note("player.crossfade", "seconds", sec);
                    });
        }
        sheet.show();
    }

    private void chooseSleep() {
        boolean chaptered = !chapters.isEmpty() && controller != null;
        String[] labels = chaptered
                ? new String[] { "Off", "15 minutes", "30 minutes", "45 minutes", "1 hour", "End of chapter", "At the end of this" }
                : new String[] { "Off", "15 minutes", "30 minutes", "45 minutes", "1 hour", "At the end of this" };
        new AlertDialog.Builder(this, DaylightTheme.alert())
                .setTitle("Sleep timer")
                .setItems(labels, (d, which) -> {
                    if (controller == null) return;
                    Bundle args = new Bundle();
                    int minutes;
                    if (chaptered && which == 5) {
                        minutes = SleepTimer.END_OF_CHAPTER;
                        args.putLong(SleepTimer.ARG_AT_MS, chapters.endAt(controller.getCurrentPosition()));
                        note("sleep.end-of-chapter", "chapter", chapters.indexAt(controller.getCurrentPosition()) + 1);
                    } else {
                        minutes = SLEEP_MINUTES[chaptered && which == 6 ? 5 : which];
                    }
                    args.putInt(SleepTimer.ARG_MINUTES, minutes);
                    controller.sendCustomCommand(new SessionCommand(SleepTimer.ACTION, Bundle.EMPTY), args);
                    note("player.sleep", "minutes", minutes);
                    main.postDelayed(this::render, 200);
                })
                .show();
    }

    /**
     * On this phone, the session's own Stop (what the car and the notification use): it also
     * clears the queue and the widget. A screen's Stop is the player command.
     */
    private void stop() {
        SessionCommand own = new SessionCommand(CarControls.STOP_ACTION, Bundle.EMPTY);
        if (!remote() && controller.isSessionCommandAvailable(own)) controller.sendCustomCommand(own, Bundle.EMPTY);
        else controller.stop();
    }

    private void cycleRepeat() {
        int m = controller.getRepeatMode();
        controller.setRepeatMode(m == Player.REPEAT_MODE_OFF ? Player.REPEAT_MODE_ALL
                : m == Player.REPEAT_MODE_ALL ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
    }

    private void confirmClear() {
        if (controller == null) return;
        new AlertDialog.Builder(this, DaylightTheme.alert())
                .setMessage(remote() ? "Clear the queue on " + targetName + "?" : "Clear the queue?")
                .setPositiveButton("Clear", (d, w) -> {
                    if (controller != null) controller.clearMediaItems();
                    setStage(Stage.ART);
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    /**
     * While a screen is the target, the volume keys set its volume (Jellyfin hides its
     * slider where there are physical keys). On this phone they stay the phone's.
     */
    @Override public boolean onKeyDown(int keyCode, KeyEvent event) {
        boolean up = keyCode == KeyEvent.KEYCODE_VOLUME_UP, down = keyCode == KeyEvent.KEYCODE_VOLUME_DOWN;
        if ((up || down) && remote() && can(Player.COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS)) {
            // The level is worked out from the one before and set outright, so what the line
            // says, the player's placeholder and what the screen is asked for are one number.
            int level = Math.max(0, Math.min(100, controller.getDeviceVolume() + (up ? 1 : -1) * ScreenCommands.VOLUME_STEP));
            controller.setDeviceVolume(level, 0);
            volumeLine = "Volume " + level + " on " + targetName;
            main.removeCallbacks(clearVolumeLine);
            main.postDelayed(clearVolumeLine, 1500);
            render();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    // ── the D-pad: the phone as a TV remote for a screen-framework screen ─────

    private void showPad(boolean on) {
        padShown = on && remote();
        pad.setVisibility(padShown ? View.VISIBLE : View.GONE);
        player.setVisibility(padShown ? View.GONE : View.VISIBLE);
        padToggle.setImageTintList(ColorStateList.valueOf(padShown ? theme.primary : theme.ink));
        padToggle.setContentDescription(padShown ? "Show the player" : "Remote control");
        Log.i(TAG, "now playing pad " + (padShown ? "shown" : "hidden") + " for " + target);
    }

    /**
     * One press to the target screen. Sent on the pad's own thread, in order; a press
     * that waited over PAD_STALE_MS is dropped. Never retried. The answer is the screen's
     * own: delivered (200), off (409), no answer (502).
     */
    private void press(String action, String direction) {
        if (!remote()) return;
        final String device = target, name = targetName;
        final long queuedAt = SystemClock.elapsedRealtime();
        final String what = action + (direction == null ? "" : " " + direction);
        padIo.execute(() -> {
            if (SystemClock.elapsedRealtime() - queuedAt > PAD_STALE_MS) {
                Log.i(TAG, "remote input " + what + " not sent: waited too long");
                main.post(() -> padLine("Too slow to send; try again"));
                return;
            }
            JSONObject reply;
            try {
                JSONObject request = new JSONObject().put("op", "screen-command").put("device", device)
                        .put("command", "input").put("action", action);
                if (direction != null) request.put("direction", direction);
                reply = new JSONObject(media.screenCommand(request, 4000));
            } catch (Exception unreachable) {
                reply = null;
            }
            JSONObject answered = reply;
            Log.i(TAG, "remote input " + what + " -> " + (answered == null ? "unreachable"
                    : (answered.optInt("status", 0) + " " + answered.optString("code", "")).trim()));
            note("remote.input", "action", action, "direction", direction == null ? "" : direction,
                    "status", answered == null ? 0 : answered.optInt("status", 0));
            main.post(() -> {
                if (!device.equals(target)) return;
                String line = ScreenPlayer.commandLine(answered, name);
                if (!line.isEmpty()) padLine(line.startsWith("Not confirmed") ? name + " did not respond" : line);
            });
        });
    }

    private void padLine(String line) {
        padLineUntil = SystemClock.elapsedRealtime() + 4000;
        padStatus.setText(line);
        main.removeCallbacks(clearPadStatus);
        main.postDelayed(clearPadStatus, 4000);
    }

    /**
     * The queue's strip (Plexamp, Spotify): a thin progress line, the cover and name of what
     * plays (a tap closes the queue), play/pause, next, and the queue button lit to close it.
     * The queue list fills everything between the top bar and this row.
     */
    private LinearLayout buildStrip() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        stripProgress = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        stripProgress.setMax(1000);
        stripProgress.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        box.addView(stripProgress, new LinearLayout.LayoutParams(-1, dp(3)));
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(64));
        stripCover = new ImageView(this);
        stripCover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        stripCover.setClipToOutline(true);
        stripCover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        row.addView(stripCover, new LinearLayout.LayoutParams(dp(44), dp(44)));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPaddingRelative(dp(12), 0, dp(8), 0);
        stripTitle = new TextView(this);
        stripTitle.setMaxLines(1);
        stripTitle.setEllipsize(TextUtils.TruncateAt.END);
        words.addView(stripTitle);
        stripBy = new TextView(this);
        stripBy.setMaxLines(1);
        stripBy.setEllipsize(TextUtils.TruncateAt.END);
        words.addView(stripBy);
        words.setOnClickListener(v -> setStage(Stage.ART));
        words.setContentDescription("Show the player");
        UiTelemetry.tag(words, "queue.strip-item");
        row.addView(words, new LinearLayout.LayoutParams(0, dp(56), 1));
        stripPlay = icon(R.drawable.daylight_np_play, "Play", 0, () -> playPause.performClick());
        stripNext = icon(R.drawable.daylight_np_next, "Next", 0, () -> next.performClick());
        stripQueue = icon(R.drawable.daylight_np_queue, "Hide the queue", 0, () -> setStage(Stage.ART));
        UiTelemetry.tag(stripPlay, "queue.strip-play");
        UiTelemetry.tag(stripNext, "queue.strip-next");
        UiTelemetry.tag(stripQueue, "queue.strip-close");
        for (ImageButton b : new ImageButton[] { stripPlay, stripNext, stripQueue }) row.addView(b, new LinearLayout.LayoutParams(dp(48), dp(48)));
        box.addView(row);
        return box;
    }

    /** The strip's words, button and progress, from the full player's own (drawn by render and the ticker). */
    private void renderStrip(long position, long duration) {
        if (strip == null || strip.getVisibility() != View.VISIBLE) return;
        QueueChrome.Line line = QueueChrome.line(title.getText(), longForm() ? albumLine.getText() : artistLine.getText());
        if (!TextUtils.equals(stripTitle.getText(), line.title)) stripTitle.setText(line.title);
        if (!TextUtils.equals(stripBy.getText(), line.by)) stripBy.setText(line.by);
        boolean pauses = "Pause".contentEquals(playPause.getContentDescription());
        stripPlay.setImageResource(pauses ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play);
        stripPlay.setContentDescription(pauses ? "Pause" : "Play");
        enable(stripPlay, playPause.isEnabled());
        enable(stripNext, next.isEnabled());
        stripProgress.setProgress(QueueChrome.permille(position, duration));
        if (stripCover.getDrawable() != art.getDrawable()) stripCover.setImageDrawable(art.getDrawable());
    }

    private LinearLayout buildPad() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(0, dp(24), 0, dp(8));
        int key = Math.min(dp(96), (getResources().getDisplayMetrics().widthPixels - dp(64)) / 3);

        android.widget.GridLayout grid = new android.widget.GridLayout(this);
        grid.setColumnCount(3);
        grid.setRowCount(3);
        View[][] cells = {
                { null, padKey(R.drawable.daylight_np_expand, 180, "Up", "navigate", "up"), null },
                { padKey(R.drawable.daylight_np_expand, 90, "Left", "navigate", "left"), okKey(),
                  padKey(R.drawable.daylight_np_expand, -90, "Right", "navigate", "right") },
                { null, padKey(R.drawable.daylight_np_expand, 0, "Down", "navigate", "down"), null },
        };
        for (View[] row : cells) {
            for (View cell : row) {
                android.widget.GridLayout.LayoutParams lp = new android.widget.GridLayout.LayoutParams();
                lp.width = key; lp.height = key;
                lp.setMargins(dp(6), dp(6), dp(6), dp(6));
                grid.addView(cell == null ? new View(this) : cell, lp);
            }
        }
        // Wrapped, so the cross is centred (a vertical LinearLayout would stretch it to the row).
        box.addView(grid, new LinearLayout.LayoutParams(-2, -2));

        backKey = new LinearLayout(this);
        backKey.setGravity(Gravity.CENTER);
        backKey.setMinimumHeight(dp(56));
        backKey.setPadding(dp(28), 0, dp(28), 0);
        backIcon = new ImageView(this);
        backIcon.setImageResource(R.drawable.daylight_np_back);
        backKey.addView(backIcon, new LinearLayout.LayoutParams(dp(22), dp(22)));
        backLabel = new TextView(this);
        backLabel.setText("Back");
        backLabel.setPadding(dp(10), 0, 0, 0);
        backKey.addView(backLabel);
        backKey.setContentDescription("Back");
        backKey.setOnClickListener(v -> { tick(v); press("escape", null); });
        LinearLayout.LayoutParams backLp = new LinearLayout.LayoutParams(-2, -2);
        backLp.topMargin = dp(20);
        box.addView(backKey, backLp);

        padStatus = new TextView(this);
        padStatus.setGravity(Gravity.CENTER_HORIZONTAL);
        padStatus.setPadding(0, dp(16), 0, 0);
        box.addView(padStatus, new LinearLayout.LayoutParams(-1, -2));
        return box;
    }

    /** A direction: pressed on touch-down, repeated while held (R6), like a gamepad's D-pad. */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private View padKey(int icon, float rotation, String description, String action, String direction) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(icon);
        b.setRotation(rotation);
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        b.setPadding(dp(22), dp(22), dp(22), dp(22));
        b.setContentDescription(description);
        padSurfaces.add(b);
        final Runnable[] repeat = new Runnable[1];
        repeat[0] = () -> { press(action, direction); main.postDelayed(repeat[0], PAD_REPEAT_MS); };
        b.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    v.setPressed(true);
                    tick(v);
                    press(action, direction);
                    main.postDelayed(repeat[0], PAD_REPEAT_FIRST_MS);
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    v.setPressed(false);
                    main.removeCallbacks(repeat[0]);
                    return true;
                default:
                    return true;
            }
        });
        // TalkBack and switch access activate with a click, not a touch.
        b.setOnClickListener(v -> press(action, direction));
        return b;
    }

    private View okKey() {
        okKey = new TextView(this);
        okKey.setText("OK");
        okKey.setGravity(Gravity.CENTER);
        okKey.setContentDescription("OK");
        okKey.setClickable(true);
        okKey.setFocusable(true);
        okKey.setOnClickListener(v -> { tick(v); press("select", null); });
        return okKey;
    }

    private static void tick(View v) {
        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
    }

    // ── layout ───────────────────────────────────────────────────────────────

    private void buildViews() {
        root = new FrameLayout(this);
        backdrop = new ImageView(this);
        backdrop.setScaleType(ImageView.ScaleType.CENTER_CROP);
        backdrop.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        backdrop.setVisibility(View.GONE);
        root.addView(backdrop, new FrameLayout.LayoutParams(-1, -1));
        backdropFade = new View(this);
        root.addView(backdropFade, new FrameLayout.LayoutParams(-1, -1));

        // No outer scroll: the stage takes the height the rows below leave, so lyrics and a
        // long queue scroll inside it and the transport never leaves the screen.
        blackout = new View(this);
        blackout.setBackgroundColor(0xff000000);
        blackout.setVisibility(View.GONE);
        root.addView(blackout, new FrameLayout.LayoutParams(-1, -1));
        col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        // The window class's margins, the column centred past 720 dp, or two panes (applyPanes, below).
        col.setPadding(dp(Space.L), dp(Space.XS), dp(Space.L), dp(Space.M));
        root.addView(col, new FrameLayout.LayoutParams(-1, -1));
        fsLayer = new FullscreenLayer(this, new FullscreenLayer.Host() {
            @Override public MediaController controller() { return controller; }
            @Override public void exit() { if (layoutMode == VideoLayout.Mode.LANDSCAPE_FULL) toggleFullscreen(); }
            @Override public void openSettings() { openMore(); }
            @Override public void openTargets() { NowPlayingActivity.this.openTargets(); }
            @Override public boolean touchExploration() { return touchExploring(); }
            @Override public boolean sheetOpen() { return net.kckern.daylight.shellkit.BottomSheet.anyOpen(NowPlayingActivity.this); }
            @Override public void note(String event, String key, Object value) { NowPlayingActivity.this.note(event, key, value); }
        });
        root.addView(fsLayer, new FrameLayout.LayoutParams(-1, -1));

        // Top: close, where it plays, and the D-pad for a screen.
        LinearLayout top = new LinearLayout(this);
        topBar = top;
        top.setGravity(Gravity.CENTER_VERTICAL);
        close = icon(R.drawable.daylight_np_expand, "Close", 0, () -> dismiss("chevron"));
        close.setOnClickListener(v -> dismiss("chevron"));
        top.addView(close, new LinearLayout.LayoutParams(dp(48), dp(48)));
        pick = new LinearLayout(this);
        pick.setGravity(Gravity.CENTER);
        pick.setMinimumHeight(dp(48));
        targetIcon = new ImageView(this);
        pick.addView(targetIcon, new LinearLayout.LayoutParams(dp(18), dp(18)));
        targetLabel = new TextView(this);
        targetLabel.setPaddingRelative(dp(Space.S), 0, dp(Space.XS), 0);
        targetLabel.setMaxLines(1);
        targetLabel.setEllipsize(TextUtils.TruncateAt.END);
        pick.addView(targetLabel);
        targetCaret = new ImageView(this);
        targetCaret.setImageResource(R.drawable.daylight_np_expand);
        pick.addView(targetCaret, new LinearLayout.LayoutParams(dp(18), dp(18)));
        pick.setOnClickListener(v -> openTargets());
        pick.setContentDescription("Choose where to play");
        top.addView(pick, new LinearLayout.LayoutParams(0, -2, 1));
        // Aa: the text size, on the text stage only (spec 5.5).
        aaButton = new TextView(this);
        aaButton.setText("Aa");
        aaButton.setGravity(Gravity.CENTER);
        aaButton.setContentDescription("Text size");
        aaButton.setVisibility(View.GONE);
        aaButton.setOnClickListener(v -> textStage.showSizes(v));
        UiTelemetry.tag(aaButton, "text.aa");
        top.addView(aaButton, new LinearLayout.LayoutParams(dp(48), dp(48)));
        // Show picture: a talk's text stage in Read (spec 7.2), beside Aa.
        pictureButton = icon(R.drawable.daylight_np_picture_show, TextWords.SHOW_PICTURE, 0, this::showPicture);
        pictureButton.setVisibility(View.GONE);
        top.addView(pictureButton, top.indexOfChild(aaButton), new LinearLayout.LayoutParams(dp(48), dp(48)));
        padToggle = icon(R.drawable.daylight_np_dpad, "Remote control", 0, () -> showPad(!padShown));
        // The pad does not need the player: it may be the only way to reach the screen.
        padToggle.setOnClickListener(v -> showPad(!padShown));
        FrameLayout padSlot = new FrameLayout(this);
        padSlot.addView(padToggle, new FrameLayout.LayoutParams(-1, -1));
        top.addView(padSlot, new LinearLayout.LayoutParams(dp(48), dp(48)));
        col.addView(top);
        // The top bar and the deck are drawn over the picture in fullscreen: nothing clips them, and they sit above it.
        col.addOnLayoutChangeListener(colFit);
        col.setClipChildren(false);
        col.setClipToPadding(false);
        top.setElevation(dp(2));

        // The player, and in its place the D-pad when a screen is driven by hand.
        player = new LinearLayout(this);
        player.setOrientation(LinearLayout.VERTICAL);
        col.addView(player, new LinearLayout.LayoutParams(-1, 0, 1));
        pad = buildPad();
        pad.setTag(R.id.daylight_np_own_drag, Boolean.TRUE);
        pad.setVisibility(View.GONE);
        col.addView(pad, new LinearLayout.LayoutParams(-1, -2));

        // The stage: the cover (swipe to skip), the lyrics or the queue. Its lists reach into the page
        // margin by a flat list item's padding (ListItem.FLAT_INSET_DP), so their words line up with
        // the deck while a row's ripple runs to the window's edge on a phone: nothing clips them.
        stageBox = new FrameLayout(this);
        stageBox.setClipChildren(false);
        stageBox.setMinimumHeight(dp(96));
        artFrame = new AspectFrame(this);
        // The frame is clipped to its rounded corners, so the surface behind the cover never shows a square corner.
        artFrame.setClipToOutline(true);
        artFrame.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override public void getOutline(View v, android.graphics.Outline outline) {
                outline.setRoundRect(0, 0, v.getWidth(), v.getHeight(), layoutMode == VideoLayout.Mode.PORTRAIT_STAGE ? videoCorner : 0f);
            }
        });
        art = new ImageView(this);
        art.setScaleType(ImageView.ScaleType.CENTER_CROP);
        art.setClipToOutline(true);
        art.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        // The picture, under the cover (the poster): a SurfaceView, never a TextureView. It is gone
        // until a video is current here; the cover fades away when the first frame is drawn.
        videoSurface = new android.view.SurfaceView(this);
        videoSurface.setVisibility(View.GONE);
        artFrame.addView(videoSurface, new FrameLayout.LayoutParams(-1, -1));
        artFrame.addView(art, new FrameLayout.LayoutParams(-1, -1));
        videoSpinner = new android.widget.ProgressBar(this);
        videoSpinner.setIndeterminate(true);
        videoSpinner.setIndeterminateTintList(ColorStateList.valueOf(0xffffffff));
        videoSpinner.setVisibility(View.GONE);
        artFrame.addView(videoSpinner, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
        videoError = new LinearLayout(this);
        videoError.setOrientation(LinearLayout.VERTICAL);
        videoError.setGravity(Gravity.CENTER);
        videoError.setBackgroundColor(0xb0000000);
        videoError.setVisibility(View.GONE);
        errorWords = new TextView(this);
        errorWords.setText("Couldn\u2019t play this video");
        errorWords.setTextColor(0xffffffff);
        errorWords.setGravity(Gravity.CENTER);
        errorWords.setPadding(dp(Space.L), 0, dp(Space.L), 0);
        videoError.addView(errorWords);
        // A text button (Buttons.text), white over the picture's dark overlay (applyTheme).
        errorRetry = Buttons.text(this, "Try again");
        errorRetry.setMinWidth(dp(96));
        errorRetry.setContentDescription("Try playing this video again");
        errorRetry.setOnClickListener(v -> retryVideo());
        UiTelemetry.tag(errorRetry, "video.retry");
        videoError.addView(errorRetry);
        artFrame.addView(videoError, new FrameLayout.LayoutParams(-1, -1));
        fullscreenButton = icon(R.drawable.daylight_np_fullscreen, "Fullscreen", 0xffffffff, this::toggleFullscreen);
        fullscreenButton.setVisibility(View.GONE);
        UiTelemetry.tag(fullscreenButton, "video.fullscreen");
        FrameLayout.LayoutParams fsLp = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.BOTTOM | Gravity.END);
        fsLp.setMargins(0, 0, dp(Space.XS), dp(Space.XS));
        artFrame.addView(fullscreenButton, fsLp);
        lyricsBadge = new TextView(this);
        lyricsBadge.setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.daylight_np_lyrics, 0, 0, 0);
        lyricsBadge.setGravity(Gravity.CENTER_VERTICAL);
        lyricsBadge.setPadding(dp(Space.M), dp(Space.S), dp(Space.L), dp(Space.S));
        lyricsBadge.setCompoundDrawablePadding(dp(Space.S));
        lyricsBadge.setVisibility(View.GONE);
        lyricsBadge.setContentDescription("Show the lyrics");
        lyricsBadge.setOnClickListener(v -> { if (badgeIsText) chooseStage(Stage.TEXT, "badge"); else setStage(Stage.LYRICS); });
        UiTelemetry.tag(lyricsBadge, "cover.lyrics-badge");
        FrameLayout.LayoutParams badgeLp = new FrameLayout.LayoutParams(-2, dp(36), Gravity.BOTTOM | Gravity.END);
        badgeLp.setMargins(0, 0, dp(Space.M), dp(Space.M));
        artFrame.addView(lyricsBadge, badgeLp);
        buildUpgradeMark();
        swipeToSkip(artFrame);
        stageBox.addView(artFrame, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        lyricsView = new LyricsView(this);
        lyricsView.setSeek(ms -> {
            if (can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) { controller.seekTo(ms); clock.reset(); note("player.lyrics-seek"); }
        });
        lyricsView.setVisibility(View.GONE);
        stageBox.addView(lyricsView, new FrameLayout.LayoutParams(-1, -1));
        // In the lyrics, a small cover in the corner goes back to the cover.
        lyricsCover = new ImageView(this);
        lyricsCover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        lyricsCover.setClipToOutline(true);
        lyricsCover.setElevation(dp(4));
        lyricsCover.setVisibility(View.GONE);
        lyricsCover.setContentDescription("Show the cover");
        lyricsCover.setOnClickListener(v -> setStage(Stage.ART));
        UiTelemetry.tag(lyricsCover, "lyrics.cover");
        FrameLayout.LayoutParams thumbLp = new FrameLayout.LayoutParams(dp(52), dp(52), Gravity.TOP | Gravity.END);
        thumbLp.setMargins(0, dp(Space.XS), 0, 0);
        stageBox.addView(lyricsCover, thumbLp);
        queueBox = new LinearLayout(this);
        queueBox.setOrientation(LinearLayout.VERTICAL);
        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL);
        // The heading's words over the rows' words; Clear's words end at the page margin.
        head.setPaddingRelative(dp(ListItem.FLAT_INSET_DP), 0, dp(ListItem.FLAT_INSET_DP - Space.M), 0);
        queueHeading = new TextView(this);
        if (android.os.Build.VERSION.SDK_INT >= 28) queueHeading.setAccessibilityHeading(true);   // API 28+; minSdk is 26
        head.addView(queueHeading, new LinearLayout.LayoutParams(0, -2, 1));
        clearButton = Buttons.text(this, "Clear");
        clearButton.setOnClickListener(v -> confirmClear());
        head.addView(clearButton);
        queueBox.addView(head);
        queueScroll = new ScrollView(this);
        queueScroll.setVerticalScrollBarEnabled(false);
        queueList = new LinearLayout(this);
        queueList.setOrientation(LinearLayout.VERTICAL);
        queueScroll.addView(queueList);
        queueBox.addView(queueScroll, new LinearLayout.LayoutParams(-1, 0, 1));
        queueStage = new QueueStage(this, () -> theme);
        queueBox.addView(queueStage.view(), new LinearLayout.LayoutParams(-1, 0, 1));
        queueBox.setVisibility(View.GONE);
        stageBox.addView(queueBox, intoMargin());
        // The text stage of a text item: its header, the text and (one column) the compact transport.
        textStage = new TextStage(this, new TextStage.Host() {
            @Override public void askText(String id) { if (id.equals(detailFor)) NowPlayingActivity.this.askText(id, textFromTextStage); }
            @Override public void note(String name, Object... kv) { NowPlayingActivity.this.note(name, kv); }
            @Override public void onBlockTap(int block) { playFromBlock(block); }
            @Override public void onBlockHold(int block, View anchor) { blockSheet(block); }
            @Override public void onReadingHere(int block) { readingHere(block); }
            @Override public boolean playWhenReady() { MediaController c = controller; return c == null || c.getPlayWhenReady(); }
        }, compactControls());
        textStage.view().setVisibility(View.GONE);
        stageBox.addView(textStage.view(), new FrameLayout.LayoutParams(-1, -1));
        // A talk's picture in Watch and read (TalkPicture): docked in the text stage, beside it in two panes (placeTalkPicture).
        talkPicture = new TalkPicture(this, new TalkPicture.Host() {
            @Override public void onHide() { if (controller != null) hidePicture(); }
            @Override public void onFullscreen() { if (controller != null) pictureFullscreen(); }
            @Override public void onTapPicture() { if (controller != null) playPauseTapped(); }
            @Override public void onTryAgain() { retryVideo(); }
        });
        talkPicture.setVisibility(View.GONE);
        textStage.dock().addView(talkPicture, new FrameLayout.LayoutParams(-1, -2));
        sideCover = new ImageView(this);
        sideCover.setAdjustViewBounds(true);
        sideCover.setMaxHeight(dp(240));
        sideCover.setScaleType(ImageView.ScaleType.FIT_CENTER);
        sideCover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        sideCover.setVisibility(View.GONE);
        startBox = new ScrollView(this);
        startBox.setVerticalScrollBarEnabled(false);
        startList = new LinearLayout(this);
        startList.setOrientation(LinearLayout.VERTICAL);
        startBox.addView(startList);
        startBox.setVisibility(View.GONE);
        stageBox.addView(startBox, intoMargin());
        player.addView(stageBox, new LinearLayout.LayoutParams(-1, 0, 1));

        // Under the stage, the player's deck (seek bar, names, transport, the icon row). The
        // queue takes the whole stage: the deck gives way to a one-row strip (QueueChrome).
        deck = new LinearLayout(this);
        deck.setOrientation(LinearLayout.VERTICAL);
        player.addView(deck, new LinearLayout.LayoutParams(-1, -2));
        // The supporting pane of a wide window: the deck (or the strip) moves into it (applyPanes).
        side = new LinearLayout(this);
        side.setOrientation(LinearLayout.VERTICAL);
        side.setGravity(Gravity.CENTER_VERTICAL);
        side.setClipChildren(false);
        side.setClipToPadding(false);
        deck.setElevation(dp(2));
        player.setClipChildren(false);
        player.setClipToPadding(false);
        // The seek bar is the track's loudness, with the times at its ends.
        LinearLayout seekRow = new LinearLayout(this);
        // The times sit level with the bars, below the scale's band when there is one.
        seekRow.setGravity(Gravity.BOTTOM);
        elapsed = new TextView(this);
        elapsed.setMinWidth(dp(44));
        elapsed.setMinHeight(dp(48));
        elapsed.setGravity(Gravity.CENTER_VERTICAL);
        remaining = new TextView(this);
        remaining.setMinWidth(dp(44));
        remaining.setMinHeight(dp(48));
        remaining.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        remaining.setOnClickListener(v -> {
            timeDisplay = timeDisplay.next();
            note("player.time-display", "mode", timeDisplay.name().toLowerCase(Locale.ROOT));
            prefs().edit().putString("time", timeDisplay.name()).apply();
            tickPosition();
        });
        remaining.setContentDescription("Switch between time left and length");
        wave = new WaveformBar(this);
        wave.setTag(R.id.daylight_np_own_drag, Boolean.TRUE);
        wave.setPadding(dp(Space.S), dp(Space.XS), dp(Space.S), dp(Space.XS));
        wave.setListener(new WaveformBar.Listener() {
            @Override public void onScrub(float fraction, boolean done) {
                MediaController c = controller;
                if (c == null) return;
                long d = c.getDuration();
                if (d == C.TIME_UNSET || d <= 0) return;
                long to = (long) (fraction * d);
                setTimes(to, d, c.getPlaybackParameters().speed);
                if (done && can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) {
                    note("player.scrub", "fromPct", Math.round(100f * c.getCurrentPosition() / d), "toPct", Math.round(100f * fraction));
                    if (!remote()) localSeek.ask(to);
                    c.seekTo(to);
                    clock.reset();
                    textStage.follow("seek");
                }
            }
            @Override public void onStep(int direction) {
                if (controller == null) return;
                if (direction > 0 && can(Player.COMMAND_SEEK_FORWARD)) controller.seekForward();
                else if (direction < 0 && can(Player.COMMAND_SEEK_BACK)) controller.seekBack();
                clock.reset();
            }
        });
        seekRow.addView(elapsed);
        // Its own height: 48 dp, and the time scale's band above the bars for an item of 10 min or more.
        seekRow.addView(wave, new LinearLayout.LayoutParams(0, -2, 1));
        seekRow.addView(remaining);
        LinearLayout.LayoutParams seekLp = new LinearLayout.LayoutParams(-1, -2);
        seekLp.topMargin = dp(Space.L);
        deck.addView(seekRow, seekLp);
        // Under a chapter-scoped bar, one segment per chapter (ChapterRail); a tap goes there.
        rail = new ChapterRailView(this);
        rail.setTag(R.id.daylight_np_own_drag, Boolean.TRUE);
        rail.setPadding(dp(Space.S), 0, dp(Space.S), 0);
        rail.setVisibility(View.GONE);
        rail.setListener(this::railTo);
        UiTelemetry.tag(rail, "chapters.rail");
        LinearLayout.LayoutParams railLp = new LinearLayout.LayoutParams(-1, dp(24));
        railLp.leftMargin = dp(44);
        railLp.rightMargin = dp(44);
        deck.addView(rail, railLp);

        // Artist, title, album (year): centred, as a record sleeve reads.
        artistLine = centred();
        deck.addView(artistLine);
        title = centred();
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.MARQUEE);
        title.setMarqueeRepeatLimit(-1);
        title.setSelected(true);
        title.setHorizontalFadingEdgeEnabled(true);
        deck.addView(title);
        albumLine = centred();
        deck.addView(albumLine);
        // The artist and the album open their pages (by name: a search led by that kind).
        artistLine.setOnClickListener(v -> lookupLine(artistLine, "artists"));
        albumLine.setOnClickListener(v -> lookupLine(albumLine, "albums"));
        UiTelemetry.tag(artistLine, "player.artist");
        UiTelemetry.tag(albumLine, "player.album");
        chapterLine = centred();
        chapterLine.setPadding(0, dp(Space.XS), 0, 0);
        chapterLine.setVisibility(View.GONE);
        chapterLine.setOnClickListener(v -> { if (!chapters.isEmpty()) { note("chapters.open", "from", "line"); setStage(Stage.QUEUE); } });
        UiTelemetry.tag(chapterLine, "chapters.open");
        deck.addView(chapterLine);
        qualityLine = centred();
        qualityLine.setPadding(0, dp(Space.S), 0, 0);
        deck.addView(qualityLine);
        status = centred();
        // A failed start's line is its retry (this phone only).
        status.setOnClickListener(v -> { if (failedStart != null && !remote()) retryStarting(); });
        status.setPadding(0, dp(Space.S), 0, 0);
        status.setMaxLines(1);
        status.setAutoSizeTextTypeUniformWithConfiguration(10, 14, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
        deck.addView(status);

        // One transport row: (back 10) previous, play, next (forward 10).
        transport = new LinearLayout(this);
        transport.setGravity(Gravity.CENTER);
        leftEdgeBox = edgeBox(true);
        rightEdgeBox = edgeBox(false);
        prev = icon(R.drawable.daylight_np_previous, "Previous", 0, this::previousTapped);
        playPause = icon(R.drawable.daylight_np_play, "Play", 0, this::playPauseTapped);
        playPause.setPadding(dp(Space.XL), dp(Space.XL), dp(Space.XL), dp(Space.XL));
        next = icon(R.drawable.daylight_np_next, "Next", 0, this::nextTapped);
        prev.setPadding(dp(Space.L), dp(Space.L), dp(Space.L), dp(Space.L));
        next.setPadding(dp(Space.L), dp(Space.L), dp(Space.L), dp(Space.L));
        // Only the play disc is a fixed size; the others share what is left, so the row fits
        // any width (a 411 dp phone spilled the ±10 buttons off both edges).
        transport.addView(leftEdgeBox, new LinearLayout.LayoutParams(0, dp(52), 1));
        transport.addView(prev, new LinearLayout.LayoutParams(0, dp(64), 1.2f));
        LinearLayout.LayoutParams discLp = new LinearLayout.LayoutParams(dp(84), dp(84));
        discLp.setMarginStart(dp(Space.S));
        discLp.setMarginEnd(dp(Space.S));
        transport.addView(playPause, discLp);
        transport.addView(next, new LinearLayout.LayoutParams(0, dp(64), 1.2f));
        transport.addView(rightEdgeBox, new LinearLayout.LayoutParams(0, dp(52), 1));
        LinearLayout.LayoutParams transportLp = new LinearLayout.LayoutParams(-1, -2);
        transportLp.topMargin = dp(Space.L);
        deck.addView(transport, transportLp);

        // One row of icons: queue, lyrics, shuffle, more, repeat, output.
        bottom = new LinearLayout(this);
        bottom.setGravity(Gravity.CENTER_VERTICAL);
        queueButton = icon(R.drawable.daylight_np_queue, "Queue", 0, () -> setStage(stage == Stage.QUEUE ? Stage.ART : Stage.QUEUE));
        lyricsButton = icon(R.drawable.daylight_np_lyrics, "Lyrics", 0, () -> setStage(stage == Stage.LYRICS ? Stage.ART : Stage.LYRICS));
        textButton = icon(R.drawable.daylight_np_text, TextWords.TEXT, 0, () -> chooseStage(stage == Stage.TEXT ? Stage.ART : Stage.TEXT, "button"));
        textButton.setVisibility(View.GONE);
        UiTelemetry.tag(textButton, "player.text");
        shuffleButton = icon(R.drawable.daylight_np_shuffle, "Shuffle", 0, () -> controller.setShuffleModeEnabled(!controller.getShuffleModeEnabled()));
        moreButton = icon(R.drawable.daylight_np_more, "More", 0, this::openMore);
        speedButton = new TextView(this);
        speedButton.setGravity(Gravity.CENTER);
        speedButton.setVisibility(View.GONE);
        speedButton.setOnClickListener(v -> { if (controller != null) chooseSpeed(); });
        UiTelemetry.tag(speedButton, "speed");
        // The sleep timer can be cancelled when nothing plays any more.
        moreButton.setOnClickListener(v -> openMore());
        repeatButton = icon(R.drawable.daylight_np_repeat, "Repeat", 0, this::cycleRepeat);
        outputButton = icon(R.drawable.daylight_np_cast, "Play on", 0, this::openTargets);
        outputButton.setOnClickListener(v -> openTargets());
        for (ImageButton b : new ImageButton[] { queueButton, lyricsButton, shuffleButton, moreButton, repeatButton, outputButton }) {
            FrameLayout slot = new FrameLayout(this);
            slot.addView(b, new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER));
            if (b == shuffleButton) slot.addView(speedButton, new FrameLayout.LayoutParams(dp(64), dp(48), Gravity.CENTER));
            if (b == lyricsButton) slot.addView(textButton, new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER));
            bottom.addView(slot, new LinearLayout.LayoutParams(0, dp(52), 1));
        }
        LinearLayout.LayoutParams bottomLp = new LinearLayout.LayoutParams(-1, -2);
        bottomLp.topMargin = dp(Space.M);
        deck.addView(bottom, bottomLp);

        strip = buildStrip();
        strip.setVisibility(View.GONE);
        LinearLayout.LayoutParams stripLp = new LinearLayout.LayoutParams(-1, -2);
        stripLp.topMargin = dp(Space.S);
        player.addView(strip, stripLp);

        setContentView(root);
        applyPanes();
        applyTheme();
        render();
    }

    /** A stage list's place: the stage's, widened into the page margin by a flat list item's padding. */
    private FrameLayout.LayoutParams intoMargin() {
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -1);
        lp.setMarginStart(-dp(ListItem.FLAT_INSET_DP));
        lp.setMarginEnd(-dp(ListItem.FLAT_INSET_DP));
        return lp;
    }

    // The transport's handlers: the deck's row and the text stage's compact transport run the same ones.

    private void playPauseTapped() {
        if (starting != null) { if (active(controller)) controller.pause(); return; }
        if (active(controller)) controller.pause();
        else { if (controller.getPlaybackState() == Player.STATE_IDLE) controller.prepare(); controller.play(); }
    }

    private void previousTapped() {
        if (!chapterSkip(false)) controller.seekToPrevious();
        clock.reset();
    }

    private void nextTapped() {
        skipNext();
        clock.reset();
    }

    /** ±10 s; the text follows the reading again (spec 5.3). */
    private void jump(boolean forward) {
        if (forward) controller.seekForward(); else controller.seekBack();
        clock.reset();
        textStage.follow("seek");
    }

    /** The compact transport's buttons: the deck's handlers, behind the same guard as the deck's icons. */
    private CompactTransport.Host compactControls() {
        return new CompactTransport.Host() {
            @Override public void playPause() { guarded(NowPlayingActivity.this::playPauseTapped); }
            @Override public void back10() { if (can(Player.COMMAND_SEEK_BACK)) guarded(() -> jump(false)); }
            @Override public void forward10() { if (can(Player.COMMAND_SEEK_FORWARD)) guarded(() -> jump(true)); }
            @Override public void previous() { guarded(NowPlayingActivity.this::previousTapped); }
            @Override public void next() { guarded(NowPlayingActivity.this::nextTapped); }
            @Override public void speed(View anchor) { if (controller != null) chooseSpeed(); }
            @Override public void cover() { chooseStage(Stage.ART, "cover"); }
            @Override public void seekTo(long ms) {
                MediaController c = controller;
                if (c == null || !can(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) return;
                if (!remote()) localSeek.ask(ms);
                c.seekTo(ms);
                clock.reset();
                note("player.scrub", "from", "text");
                textStage.follow("seek");
            }
        };
    }

    private void guarded(Runnable action) {
        if (controller == null) return;
        try { action.run(); } catch (RuntimeException e) { Log.w(TAG, "now playing: " + e.getClass().getSimpleName()); }
    }

    /** Back and forward 10 s for long items: the icon with "10" over it. */
    private FrameLayout edgeBox(boolean left) {
        FrameLayout box = new FrameLayout(this);
        ImageButton b = icon(left ? R.drawable.daylight_np_replay : R.drawable.daylight_np_forward,
                left ? "Back 10 seconds" : "Forward 10 seconds", 0, () -> jump(!left));
        box.addView(b, new FrameLayout.LayoutParams(-1, -1));
        TextView number = new TextView(this);
        number.setText("10");
        number.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        FrameLayout.LayoutParams nLp = new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER);
        nLp.topMargin = dp(2);
        box.addView(number, nLp);
        if (left) { leftEdge = b; leftEdgeNumber = number; } else { rightEdge = b; rightEdgeNumber = number; }
        return box;
    }

    /**
     * Swipe the cover sideways to skip, as in Plexamp: it follows the finger, and past a
     * quarter of its width (or a quick flick) it leaves and the next or previous item
     * comes. A tick on a skip. Otherwise it springs back.
     */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private void swipeToSkip(View v) {
        final float[] downX = new float[1];
        final long[] downAt = new long[1];
        v.setOnTouchListener((view, e) -> {
            // A video's picture does not skip on a swipe (Chrome.swipeSkips): a tap dims or shows the controls.
            if (videoStage.state() != VideoStage.State.HIDDEN && !Chrome.swipeSkips(MediaKind.VIDEO)) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX[0] = e.getRawX();
                        downAt[0] = e.getEventTime();
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (Math.abs(e.getRawX() - downX[0]) < dp(8) && e.getEventTime() - downAt[0] < 400) {
                            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                            if (layoutMode.overlaysControls()) { setOverlayShown(!overlayShown); armAutoHide(true); }
                            else setControlsDim(!controlsDim);
                        }
                        return true;
                    default:
                        return true;
                }
            }
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX[0] = e.getRawX();
                    downAt[0] = e.getEventTime();
                    view.animate().cancel();
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = e.getRawX() - downX[0];
                    if (Math.abs(dx) > dp(8)) view.getParent().requestDisallowInterceptTouchEvent(true);
                    view.setTranslationX(dx);
                    view.setAlpha(1f - Math.min(0.5f, Math.abs(dx) / (view.getWidth() * 2f)));
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    float moved = e.getRawX() - downX[0];
                    long ms = Math.max(1, e.getEventTime() - downAt[0]);
                    boolean flick = Math.abs(moved) > dp(48) && Math.abs(moved) / ms > 0.6f;
                    boolean far = Math.abs(moved) > view.getWidth() / 4f;
                    boolean forward = moved < 0;
                    if (e.getActionMasked() == MotionEvent.ACTION_UP && Math.abs(moved) < dp(8) && ms < 400) {
                        view.animate().translationX(0).alpha(1f).setDuration(120).start();
                        // A tap, not a swipe: the cover turns to the lyrics when there are some.
                        if (!lyrics.isEmpty()) { view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY); setStage(Stage.LYRICS); }
                        return true;
                    }
                    boolean allowed = forward ? canSkipNext() : can(Player.COMMAND_SEEK_TO_PREVIOUS);
                    if (e.getActionMasked() == MotionEvent.ACTION_UP && (flick || far) && allowed && controller != null) {
                        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                        note("player.swipe-skip", "direction", forward ? "next" : "previous");
                        float out = (forward ? -1 : 1) * view.getWidth();
                        // The cover that slides in is the next (or previous) item's, never the old one again.
                        final Uri incoming = incomingArt(forward);
                        view.animate().translationX(out).alpha(0f).setDuration(160).withEndAction(() -> {
                            if (controller == null) return;
                            if (forward) skipNext(); else controller.seekToPrevious();
                            clock.reset();
                            if (incoming != null) showIncoming(incoming);
                            view.setTranslationX(-out * 0.35f);
                            view.animate().translationX(0).alpha(1f).setDuration(220).start();
                        }).start();
                    } else {
                        view.animate().translationX(0).alpha(1f).setDuration(200).start();
                    }
                    return true;
                default:
                    return true;
            }
        });
        v.setContentDescription("Cover. Tap for lyrics; swipe left for next, right for previous");
        UiTelemetry.tag(v, "cover");
        v.setClickable(true);
    }

    /**
     * The cover of the item a swipe goes to: Uri.EMPTY when it has none (a neutral box), null
     * when the swipe stays on this item (a chapter, a restart).
     */
    private Uri incomingArt(boolean forward) {
        MediaController c = controller;
        if (c == null || !chapters.isEmpty()) return null;
        int to = forward ? c.getNextMediaItemIndex() : c.getPreviousMediaItemIndex();
        // Previous past 3 s restarts this item (Media3's rule): the same cover stays.
        if (!forward && c.getCurrentPosition() > 3000) return null;
        if (to == C.INDEX_UNSET || to < 0 || to >= c.getMediaItemCount()) return null;
        Uri u = c.getMediaItemAt(to).mediaMetadata.artworkUri;
        return u == null ? Uri.EMPTY : u;
    }

    /** Draws the incoming item's cover from memory (or a neutral box) before the player says it moved. */
    private void showIncoming(Uri uri) {
        String url = uri == null ? "" : uri.toString();
        Bitmap seen = url.isEmpty() ? null : PlaylistArtwork.cachedAny(url, 900);
        if (seen != null) showArtwork(seen); else placeholder(R.drawable.daylight_np_note);
        // render() decides again from the player, loading the full size if only a smaller copy was in memory.
        shownArtwork = null;
    }

    /** Every color on the screen, from the theme (the cover's, when it has one). */
    private void applyTheme() {
        DaylightTheme t = theme;
        int top = ThemeColors.mix(t.background, t.primary, t.dark ? 0.30 : 0.18);
        GradientDrawable page = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[] { top, t.background, t.background });
        root.setBackground(page);
        // The soft cover fades into the page from a little below the top.
        backdrop.setAlpha(t.dark ? 0.55f : 0.35f);
        backdropFade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[] { DaylightTheme.withAlpha(t.background, 0x40), DaylightTheme.withAlpha(t.background, 0xd0), t.background }));
        Window w = getWindow();
        w.setStatusBarColor(top);
        w.setNavigationBarColor(t.background);
        View decor = w.getDecorView();
        int flags = decor.getSystemUiVisibility();
        flags = t.dark ? flags & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR : flags | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        decor.setSystemUiVisibility(flags);

        restyleOverlay();
        art.setBackground(t.round(t.tile, DaylightTheme.Radius.MEDIUM));
        // Fully opaque over the cover and the poster (nothing shows through), rounded like them.
        videoError.setBackground(t.round(0xff000000 | ThemeColors.mix(t.background, 0xff000000, 0.6), DaylightTheme.Radius.MEDIUM));
        videoCorner = t.radius(DaylightTheme.Radius.MEDIUM);
        artFrame.invalidateOutline();
        t.style(lyricsBadge, Type.LABEL, 0xffffffff, true);
        lyricsBadge.setBackground(t.pressable(DaylightTheme.round(0xa0000000, dp(18))));
        lyricsBadge.setCompoundDrawableTintList(ColorStateList.valueOf(0xffffffff));
        // Over the picture's dark overlay, whatever the theme: white words in the theme's roles.
        t.style(errorWords, Type.BODY, 0xffffffff, false);
        t.style(errorRetry, Type.LABEL, 0xffffffff, true);
        errorRetry.setBackground(t.pressable(null));
        lyricsCover.setBackground(t.round(t.tile, DaylightTheme.Radius.SMALL));
        close.setImageTintList(ColorStateList.valueOf(t.ink));
        targetIcon.setImageTintList(ColorStateList.valueOf(t.inkMuted));
        targetCaret.setImageTintList(ColorStateList.valueOf(t.inkMuted));
        t.style(targetLabel, Type.LABEL, t.inkMuted, true);
        pick.setBackground(t.pressable(null));
        t.style(elapsed, Type.CAPTION, t.inkMuted, false);
        t.style(remaining, Type.CAPTION, t.inkMuted, false);
        elapsed.setFontFeatureSettings("tnum");
        remaining.setFontFeatureSettings("tnum");
        wave.setColors(t.primary, t.trackBuffered);
        wave.setScaleColor(t.inkMuted);
        t.style(artistLine, Type.BODY, t.inkMuted, false);
        t.style(title, Type.HEADLINE, t.ink, true);
        t.style(albumLine, Type.BODY, t.inkMuted, false);
        if (chapterLine != null) t.style(chapterLine, Type.LABEL, t.ink, false);
        if (rail != null) rail.setColors(t.ink, t.primary);
        t.style(qualityLine, Type.CAPTION, t.inkMuted, false);
        qualityLine.setLetterSpacing(0.04f);
        // Status lines are muted (rule 4: the accent is not a text colour); a failure keeps attention.
        t.style(status, Type.LABEL, t.inkMuted, false);
        // The text stage: the page's surface (paper by day, night by night), the cover's accent for the mark.
        textStage.setTheme(base, t, coverAccent);
        t.style(aaButton, Type.LABEL, t.ink, true);
        if (pictureButton != null) pictureButton.setImageTintList(ColorStateList.valueOf(t.ink));
        aaButton.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
        // The big button: a disc of the cover's color, the glyph readable on it.
        int disc = ThemeColors.mix(t.background, t.primary, t.dark ? 0.55 : 0.85);
        playPause.setBackground(DaylightTheme.round(disc, dp(42)));
        playPause.setImageTintList(ColorStateList.valueOf(ThemeColors.readableOn(disc)));
        for (ImageButton b : new ImageButton[] { prev, next, leftEdge, rightEdge }) {
            b.setImageTintList(ColorStateList.valueOf(t.ink));
            b.setBackground(t.pressable(null));
        }
        t.style(stripTitle, Type.BODY, t.ink, true);
        t.style(stripBy, Type.LABEL, t.inkMuted, false);
        stripCover.setBackground(t.round(t.tile, DaylightTheme.Radius.SMALL));
        for (ImageButton b : new ImageButton[] { stripPlay, stripNext }) {
            b.setImageTintList(ColorStateList.valueOf(t.ink));
            b.setBackground(t.pressable(null));
        }
        stripQueue.setImageTintList(ColorStateList.valueOf(t.primary));
        stripQueue.setBackground(t.pressable(null));
        stripProgress.setProgressTintList(ColorStateList.valueOf(t.primary));
        stripProgress.setProgressBackgroundTintList(ColorStateList.valueOf(t.trackBuffered));
        for (TextView n : new TextView[] { leftEdgeNumber, rightEdgeNumber }) {
            t.style(n, Type.CAPTION, t.ink, true);
        }
        for (ImageButton b : new ImageButton[] { queueButton, lyricsButton, textButton, shuffleButton, moreButton, repeatButton, outputButton, padToggle, close }) {
            b.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
        }
        // The row's icons that render() does not tint through toggle(): their vector is black.
        moreButton.setImageTintList(ColorStateList.valueOf(t.inkMuted));
        padToggle.setImageTintList(ColorStateList.valueOf(padShown ? t.primary : t.ink));
        t.style(queueHeading, Type.TITLE, t.ink, true);
        t.style(speedButton, Type.BODY, t.ink, true);
        speedButton.setBackground(t.pressable(DaylightTheme.round(0x00000000, dp(24))));
        // A text button: ink, never the accent (Buttons.text).
        t.style(clearButton, Type.LABEL, t.ink, true);
        clearButton.setBackground(t.pressable(null));
        lyricsView.setTheme(t);
        // The pad.
        for (View k : padSurfaces) {
            k.setBackground(t.pressable(DaylightTheme.round(t.surfaceVariant, dp(48))));
            ((ImageButton) k).setImageTintList(ColorStateList.valueOf(t.ink));
        }
        if (okKey != null) {
            t.style(okKey, Type.HEADLINE, t.onPrimary, true);
            okKey.setBackground(t.pressable(DaylightTheme.round(t.primary, dp(48))));
        }
        if (backKey != null) {
            backKey.setBackground(t.pressable(t.round(t.surfaceVariant, DaylightTheme.Radius.LARGE)));
            backIcon.setImageTintList(ColorStateList.valueOf(t.ink));
            t.style(backLabel, Type.BODY, t.ink, false);
            t.style(padStatus, Type.LABEL, t.primary, false);
        }
        if (stage == Stage.QUEUE) fillQueue();
        // Every state retints its icons from the new theme, the first frame and Starting too.
        if (title != null) render();
    }

    private TextView centred() {
        TextView t = new TextView(this);
        t.setGravity(Gravity.CENTER_HORIZONTAL);
        t.setMaxLines(1);
        t.setEllipsize(TextUtils.TruncateAt.END);
        return t;
    }

    /** An icon button whose action runs only while a controller is connected. Tinted by applyTheme or render. */
    private ImageButton icon(int drawable, String description, int tint, Runnable action) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(drawable);
        if (tint != 0) b.setImageTintList(ColorStateList.valueOf(tint));
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        b.setPadding(dp(12), dp(12), dp(12), dp(12));
        b.setBackground(null);
        b.setContentDescription(description);
        b.setOnClickListener(v -> {
            if (controller == null) return;
            try { action.run(); } catch (RuntimeException e) { Log.w(TAG, "now playing: " + e.getClass().getSimpleName()); }
        });
        return b;
    }

    /** The intents of the controls this screen owns (the screen player holds the screen's own): a seek here, the target switch, a share's landing. */
    private final net.kckern.daylight.cap.mediaservice.shell.Intent<Long> localSeek = PlayerIntents.seek(SystemClock::elapsedRealtime);
    private final net.kckern.daylight.cap.mediaservice.shell.Intent<String> targetIntent = PlayerIntents.target(SystemClock::elapsedRealtime);
    private final net.kckern.daylight.cap.mediaservice.shell.Intent<Boolean> shareIntent = PlayerIntents.shareLanding(SystemClock::elapsedRealtime, () -> share == null ? "" : share.line(targetName));
    private String lastSeekLine = "";
    private android.animation.ValueAnimator playRing;
    private android.graphics.drawable.RotateDrawable ring;

    /** The play/pause button's ring: a dashed circle that turns while a play or pause gap is open (PlayCue). */
    private void playCue(String line) {
        boolean spin = PlayCue.spins(line);
        if (spin && playRing == null) {
            android.graphics.drawable.GradientDrawable dash = new android.graphics.drawable.GradientDrawable();
            dash.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            dash.setStroke(dp(3), 0xccffffff, dp(6), dp(6));
            dash.setColor(0);
            ring = new android.graphics.drawable.RotateDrawable();
            ring.setDrawable(dash);
            ring.setFromDegrees(0);
            ring.setToDegrees(360);
            playPause.setForeground(ring);
            playRing = android.animation.ValueAnimator.ofInt(0, 10000);
            playRing.setDuration(1200);
            playRing.setRepeatCount(android.animation.ValueAnimator.INFINITE);
            playRing.setInterpolator(new android.view.animation.LinearInterpolator());
            playRing.addUpdateListener(a -> { if (ring != null) ring.setLevel((Integer) a.getAnimatedValue()); });
            playRing.start();
        } else if (!spin && playRing != null) {
            playRing.cancel();
            playRing = null;
            ring = null;
            playPause.setForeground(null);
        }
    }
    private android.animation.ObjectAnimator seekPulse;

    /** A seek held on a screen (PendingSeek): the elapsed time pulses softly and TalkBack hears the target once. */
    private void seekCue(String line) {
        boolean seeking = SeekCue.seeking(line);
        if (seeking && seekPulse == null) {
            seekPulse = android.animation.ObjectAnimator.ofFloat(elapsed, View.ALPHA, 1f, 0.35f);
            seekPulse.setDuration(600);
            seekPulse.setRepeatMode(android.animation.ValueAnimator.REVERSE);
            seekPulse.setRepeatCount(android.animation.ValueAnimator.INFINITE);
            seekPulse.start();
        } else if (!seeking && seekPulse != null) {
            seekPulse.cancel();
            seekPulse = null;
            elapsed.setAlpha(1f);
        }
        String say = SeekCue.announcement(lastSeekLine, line);
        lastSeekLine = line == null ? "" : line;
        if (say != null) wave.announceForAccessibility(say);
    }

    private static void enable(View v, boolean on) {
        v.setEnabled(on);
        v.setAlpha(on ? 1f : 0.3f);
        if (v instanceof ViewGroup) for (int i = 0; i < ((ViewGroup) v).getChildCount(); i++) ((ViewGroup) v).getChildAt(i).setEnabled(on);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    /**
     * The D-pad is offered for a remote target that takes input: a hub speaker locks "input" (config.locked), a
     * screen does not send the list.
     */
    static boolean padOffered(boolean remote, String lockedWords) {
        if (!remote) return false;
        if (lockedWords == null || lockedWords.isEmpty()) return true;
        for (String w : lockedWords.split(",")) if ("input".equals(w.trim())) return false;
        return true;
    }

    /** A hub speaker: its registry type says so, or its id has the speakers' shared prefix (before the list arrives). */
    static boolean speakerTarget(String type, String id) {
        return "speaker".equals(type) || (id != null && id.startsWith("speaker-"));
    }

    static String clock(long ms) {
        long s = Math.max(0, ms) / 1000;
        long h = s / 3600, m = (s % 3600) / 60, sec = s % 60;
        return h > 0 ? String.format(Locale.US, "%d:%02d:%02d", h, m, sec) : String.format(Locale.US, "%d:%02d", m, sec);
    }

    /**
     * The cover's box: as large as the stage allows, in the picture's shape (square, or
     * 16:9 for a video's still), centred.
     */
    private static final class AspectFrame extends FrameLayout {
        private float ratio = 1f;

        AspectFrame(Context c) { super(c); }

        void setRatio(float r) {
            if (r == ratio) return;
            ratio = r;
            requestLayout();
        }

        @Override protected void onMeasure(int w, int h) {
            int maxW = MeasureSpec.getSize(w), maxH = MeasureSpec.getSize(h);
            if (MeasureSpec.getMode(h) == MeasureSpec.UNSPECIFIED) maxH = Math.round(maxW * ratio);
            int width = Math.min(maxW, Math.round(maxH / ratio));
            int height = Math.round(width * ratio);
            super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY));
        }
    }

    private String fromPhoneFor = "";
    private boolean fromPhone;

    /** Whether the current track plays from its kept copy; looked up once per track, off the main thread. */
    private boolean fromPhone(MediaItem item) {
        String id = item == null ? "" : item.mediaId;
        if (!id.equals(fromPhoneFor)) {
            fromPhoneFor = id;
            fromPhone = false;
            if (!id.isEmpty() && io != null) io.execute(() -> {
                boolean here;
                try { here = KeepStore.get(this).playsFromPhone(id); } catch (RuntimeException e) { here = false; }
                boolean answer = here;
                main.post(() -> { if (id.equals(fromPhoneFor) && answer != fromPhone) { fromPhone = answer; render(); } });
            });
        }
        return fromPhone;
    }
}
