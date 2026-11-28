package net.kckern.daylight.cap.mediaservice.shell;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.GestureDetector;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;

import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.session.MediaController;

import java.util.Locale;

/**
 * Video fullscreen: an edge-to-edge black window with the picture placed by {@link VideoFit}
 * (Fit by default, pinch for Fill) and light controls over it: a top and a bottom scrim only,
 * back / title / settings on top, back 10 / play / forward 10 in the middle, the seek bar at the
 * bottom. Double-tap a side to step 10 s, tap to show or hide the controls, swipe down to leave.
 * The rules are pure (VideoFit, OverlayTimer, DoubleTapSeek); this class is the views.
 */
final class FullscreenLayer extends FrameLayout {
    /** What the activity does for the layer. */
    interface Host {
        MediaController controller();
        void exit();
        void openSettings();
        void openTargets();
        boolean touchExploration();
        boolean sheetOpen();
        void note(String event, String key, Object value);
    }

    private final Host host;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OverlayTimer timer = new OverlayTimer();
    private final DoubleTapSeek taps = new DoubleTapSeek();
    private final FrameLayout picture;
    private final View touch;
    private final View topScrim, bottomScrim;
    private final LinearLayout top, bottomRow;
    private final FrameLayout centre;
    private final TextView title, subtitle, elapsed, remaining, pill, chip, bubble, tapLabel;
    private final ImageButton back, playPause, settings, target, exit;
    private final SeekBar seek;
    private final SharedPreferences prefs;

    private TimeLabels labels;
    private LinearLayout bottomBox;
    private VideoFit.Mode fit = VideoFit.Mode.FIT;
    private VideoFit.Insets cutout = new VideoFit.Insets(0, 0, 0, 0);
    private int vw, vh, rotation;
    private float par = 1f;
    private boolean scrubbing;
    private String key = "library";
    private String itemId = "";
    private long tapFrom = -1;
    private long tapDurationAtStart;

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            update();
            if (getVisibility() == VISIBLE) main.postDelayed(this, 250);
        }
    };
    private final Runnable clearChip = this::hideChip;
    private final Runnable clearTapLabel = this::hideTapLabel;

    private void hideChip() { chip.setVisibility(GONE); }

    private void hideTapLabel() { tapLabel.setVisibility(GONE); tapFrom = -1; }

    FullscreenLayer(Context c, Host host) {
        super(c);
        this.host = host;
        prefs = c.getSharedPreferences("video-fullscreen", Context.MODE_PRIVATE);
        setBackgroundColor(0xff000000);
        setVisibility(GONE);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);

        picture = new FrameLayout(c);
        addView(picture, new LayoutParams(0, 0));

        touch = new View(c);
        touch.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        addView(touch, new LayoutParams(-1, -1));
        installGestures();

        topScrim = new View(c);
        topScrim.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0x99000000, 0x00000000 }));
        addView(topScrim, new LayoutParams(-1, 0, Gravity.TOP));
        bottomScrim = new View(c);
        bottomScrim.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, new int[] { 0xb3000000, 0x00000000 }));
        addView(bottomScrim, new LayoutParams(-1, 0, Gravity.BOTTOM));

        top = new LinearLayout(c);
        top.setGravity(Gravity.CENTER_VERTICAL);
        back = button(R.drawable.daylight_np_back, "Exit fullscreen", host::exit);
        top.addView(back, new LinearLayout.LayoutParams(dp(48), dp(48)));
        LinearLayout words = new LinearLayout(c);
        words.setOrientation(LinearLayout.VERTICAL);
        title = text(16, Typeface.BOLD);
        subtitle = text(12, Typeface.NORMAL);
        subtitle.setAlpha(0.8f);
        words.addView(title);
        words.addView(subtitle);
        top.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        target = button(R.drawable.daylight_np_cast, "Play on", host::openTargets);
        settings = button(R.drawable.daylight_np_more, "Settings: quality, speed, tracks", host::openSettings);
        top.addView(target, new LinearLayout.LayoutParams(dp(48), dp(48)));
        top.addView(settings, new LinearLayout.LayoutParams(dp(48), dp(48)));
        addView(top, new LayoutParams(-1, -2, Gravity.TOP));

        centre = new FrameLayout(c);
        LinearLayout mid = new LinearLayout(c);
        mid.setGravity(Gravity.CENTER);
        mid.addView(tenButton(true), new LinearLayout.LayoutParams(dp(56), dp(56)));
        playPause = button(R.drawable.daylight_np_play, "Play", this::togglePlay);
        playPause.setPadding(dp(14), dp(14), dp(14), dp(14));
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(dp(64), dp(64));
        plp.setMarginStart(dp(48));
        plp.setMarginEnd(dp(48));
        mid.addView(playPause, plp);
        mid.addView(tenButton(false), new LinearLayout.LayoutParams(dp(56), dp(56)));
        centre.addView(mid, new LayoutParams(-2, -2, Gravity.CENTER));
        addView(centre, new LayoutParams(-2, -2, Gravity.CENTER));

        bottomRow = new LinearLayout(c);
        bottomRow.setGravity(Gravity.CENTER_VERTICAL);
        elapsed = text(12, Typeface.NORMAL);
        remaining = text(12, Typeface.NORMAL);
        seek = new SeekBar(c);
        seek.setMax(1000);
        seek.setContentDescription("Seek");
        seek.setThumbTintList(android.content.res.ColorStateList.valueOf(0xffffffff));
        seek.setProgressTintList(android.content.res.ColorStateList.valueOf(0xffffffff));
        seek.setSecondaryProgressTintList(android.content.res.ColorStateList.valueOf(0x88ffffff));
        seek.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(0x44ffffff));
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean user) {
                if (!user) return;
                long d = duration();
                if (d <= 0) return;
                long ms = d * p / 1000;
                bubble.setText(NowPlayingActivity.clock(ms));
                bubble.setVisibility(VISIBLE);
                float x = s.getLeft() + bottomRow.getLeft() + s.getPaddingLeft() + (s.getWidth() - s.getPaddingLeft() - s.getPaddingRight()) * p / 1000f;
                bubble.setTranslationX(x - bubble.getWidth() / 2f);
                bubble.setTranslationY(bottomBox.getTop() + bottomRow.getTop() - dp(40));
                elapsed.setText(NowPlayingActivity.clock(ms));
            }
            @Override public void onStartTrackingTouch(SeekBar s) { scrubbing = true; timer.touch(SystemClock.elapsedRealtime()); }
            @Override public void onStopTrackingTouch(SeekBar s) {
                scrubbing = false;
                bubble.setVisibility(GONE);
                MediaController c2 = host.controller();
                long d = duration();
                if (c2 != null && d > 0) c2.seekTo(d * s.getProgress() / 1000);
                timer.touch(SystemClock.elapsedRealtime());
            }
        });
        exit = button(R.drawable.daylight_np_fullscreen_exit, "Exit fullscreen", host::exit);
        bottomRow.addView(elapsed, new LinearLayout.LayoutParams(-2, -2));
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, dp(40), 1);
        slp.setMarginStart(dp(8));
        slp.setMarginEnd(dp(8));
        bottomRow.addView(seek, slp);
        bottomRow.addView(remaining, new LinearLayout.LayoutParams(-2, -2));
        bottomRow.addView(exit, new LinearLayout.LayoutParams(dp(44), dp(44)));
        labels = new TimeLabels(c);
        LinearLayout bottomBox = new LinearLayout(c);
        bottomBox.setOrientation(LinearLayout.VERTICAL);
        bottomBox.addView(bottomRow, new LinearLayout.LayoutParams(-1, -2));
        bottomBox.addView(labels, new LinearLayout.LayoutParams(-1, dp(14)));
        addView(bottomBox, new LayoutParams(-1, -2, Gravity.BOTTOM));
        this.bottomBox = bottomBox;

        bubble = pillText();
        bubble.setVisibility(GONE);
        addView(bubble, new LayoutParams(-2, -2, Gravity.TOP | Gravity.START));
        pill = pillText();
        pill.setVisibility(GONE);
        addView(pill, new LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        chip = pillText();
        chip.setVisibility(GONE);
        addView(chip, new LayoutParams(-2, -2, Gravity.CENTER_HORIZONTAL | Gravity.BOTTOM));
        tapLabel = pillText();
        tapLabel.setVisibility(GONE);
        addView(tapLabel, new LayoutParams(-2, -2, Gravity.CENTER));

        setOnApplyWindowInsetsListener((v, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
                android.view.DisplayCutout dc = insets.getDisplayCutout();
                cutout = new VideoFit.Insets(dc.getSafeInsetLeft(), dc.getSafeInsetTop(), dc.getSafeInsetRight(), dc.getSafeInsetBottom());
            } else cutout = new VideoFit.Insets(0, 0, 0, 0);
            applyInsets();
            layoutPicture();
            return insets;
        });
        setControlsShown(false);
    }

    // ── what the activity drives ─────────────────────────────────────────────

    /** The surface of the player moves in here for the time fullscreen lasts. */
    void adopt(View surface, View spinner) {
        picture.removeAllViews();
        picture.addView(surface, new FrameLayout.LayoutParams(-1, -1));
        picture.addView(spinner, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
    }

    void setActive(boolean on) {
        if (on == (getVisibility() == VISIBLE)) return;
        setVisibility(on ? VISIBLE : GONE);
        main.removeCallbacks(tick);
        if (on) {
            timer.show(SystemClock.elapsedRealtime());
            setControlsShown(true);
            main.post(tick);
            requestApplyInsets();
        }
    }

    /** The item changed: its words and the remembered zoom for its kind. */
    void setItem(String contentId, String name, String sub) {
        title.setText(name == null ? "" : name);
        subtitle.setText(sub == null ? "" : sub);
        subtitle.setVisibility(sub == null || sub.isEmpty() ? GONE : VISIBLE);
        if (!contentId.equals(itemId)) {
            itemId = contentId;
            key = VideoFit.prefKey(contentId);
            String saved;
            try { saved = prefs.getString("fit." + key, "FIT"); } catch (RuntimeException e) { saved = "FIT"; }
            fit = "FILL".equals(saved) ? VideoFit.Mode.FILL : VideoFit.Mode.FIT;
            layoutPicture();
        }
    }

    /** The decoded size changed (or the first one arrived). */
    void setVideoSize(VideoSize size) {
        int w = size.width, h = size.height, r = size.unappliedRotationDegrees;
        float p = size.pixelWidthHeightRatio;
        if (w == vw && h == vh && r == rotation && p == par) return;
        vw = w; vh = h; rotation = r; par = p;
        layoutPicture();
    }

    void setStatus(CharSequence line) {
        boolean has = line != null && line.length() > 0;
        pill.setText(has ? line : "");
        pill.setVisibility(has ? VISIBLE : GONE);
        if (has) pill.setTranslationY(top.getVisibility() == VISIBLE ? top.getHeight() : dp(8));
    }

    boolean controlsShown() { return timer.shown(); }

    // ── layout ───────────────────────────────────────────────────────────────

    @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
        super.onLayout(changed, l, t, r, b);
        if (changed) { sizeScrims(); layoutPicture(); }
    }

    private void sizeScrims() {
        ViewGroup.LayoutParams a = topScrim.getLayoutParams(), z = bottomScrim.getLayoutParams();
        int h = getHeight();
        if (h <= 0) return;
        a.height = Math.round(h * 0.2f);
        z.height = Math.round(h * 0.25f);
        topScrim.setLayoutParams(a);
        bottomScrim.setLayoutParams(z);
    }

    private void applyInsets() {
        int pad = dp(8);
        top.setPadding(cutout.left + pad, Math.max(cutout.top, dp(4)), cutout.right + pad, 0);
        bottomRow.setPadding(cutout.left + pad, 0, cutout.right + pad, Math.max(cutout.bottom, dp(6)));
    }

    /** Recomputes the picture's box from the window, the cutout and the decoded size (every size, rotation, fold or PiP-exit change). */
    private void layoutPicture() {
        int w = getWidth(), h = getHeight();
        if (w <= 0 || h <= 0) return;
        VideoFit.Box b = VideoFit.place(fit, w, h, cutout, vw, vh, par, rotation);
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) picture.getLayoutParams();
        if (lp.width != b.width || lp.height != b.height || lp.leftMargin != b.left || lp.topMargin != b.top) {
            lp.width = b.width; lp.height = b.height; lp.leftMargin = b.left; lp.topMargin = b.top;
            lp.gravity = Gravity.TOP | Gravity.START;
            picture.setLayoutParams(lp);
            host.note("player.fullscreen-fit", "box", b.width + "x" + b.height + "@" + b.left + "," + b.top + " " + fit);
        }
    }

    // ── the controls ─────────────────────────────────────────────────────────

    private void setControlsShown(boolean on) {
        int v = on ? VISIBLE : GONE;
        top.setVisibility(v); bottomBox.setVisibility(v); centre.setVisibility(v);
        topScrim.setVisibility(v); bottomScrim.setVisibility(v);
        if (!on) bubble.setVisibility(GONE);
        if (on) timer.show(SystemClock.elapsedRealtime()); else timer.hide();
    }

    private void update() {
        MediaController c = host.controller();
        if (c == null) return;
        long now = SystemClock.elapsedRealtime();
        boolean playing = c.isPlaying() || (c.getPlayWhenReady() && c.getPlaybackState() == Player.STATE_BUFFERING);
        if (timer.shown() && timer.due(now, playing, scrubbing, host.sheetOpen(), host.touchExploration())) setControlsShown(false);
        if (!timer.shown()) return;
        playPause.setImageResource(playing ? R.drawable.daylight_np_pause : R.drawable.daylight_np_play);
        playPause.setContentDescription(playing ? "Pause" : "Play");
        long d = duration(), p = c.getCurrentPosition();
        if (!scrubbing) {
            elapsed.setText(NowPlayingActivity.clock(p));
            seek.setProgress(d > 0 ? (int) Math.min(1000, p * 1000 / d) : 0);
        }
        remaining.setText(d > 0 ? "-" + NowPlayingActivity.clock(d - p) : "");
        labels.set(d, seek.getLeft() + bottomRow.getLeft(), seek.getWidth());
        seek.setSecondaryProgress(d > 0 ? (int) Math.min(1000, c.getBufferedPosition() * 1000 / d) : 0);
    }

    private long duration() {
        MediaController c = host.controller();
        long d = c == null ? -1 : c.getDuration();
        return d == androidx.media3.common.C.TIME_UNSET ? -1 : d;
    }

    private void togglePlay() {
        MediaController c = host.controller();
        if (c == null) return;
        if (c.isPlaying()) c.pause();
        else { if (c.getPlaybackState() == Player.STATE_IDLE) c.prepare(); c.play(); }
        timer.touch(SystemClock.elapsedRealtime());
    }

    private void step(long ms) {
        MediaController c = host.controller();
        if (c == null) return;
        c.seekTo(DoubleTapSeek.target(c.getCurrentPosition(), ms, duration()));
        timer.touch(SystemClock.elapsedRealtime());
    }

    // ── gestures ─────────────────────────────────────────────────────────────

    private void installGestures() {
        ScaleGestureDetector scale = new ScaleGestureDetector(getContext(), new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            private float total = 1f;
            @Override public boolean onScaleBegin(ScaleGestureDetector d) { total = 1f; return true; }
            @Override public boolean onScale(ScaleGestureDetector d) { total *= d.getScaleFactor(); return true; }
            @Override public void onScaleEnd(ScaleGestureDetector d) {
                VideoFit.Mode next = VideoFit.afterPinch(fit, total);
                if (next == fit) return;
                fit = next;
                try { prefs.edit().putString("fit." + key, fit.name()).apply(); } catch (RuntimeException ignored) { }
                host.note("player.fullscreen-zoom", "mode", fit.name().toLowerCase(Locale.ROOT));
                layoutPicture();
                chip.setText(VideoFit.chip(fit));
                chip.setVisibility(VISIBLE);
                main.removeCallbacks(clearChip);
                main.postDelayed(clearChip, 1000);
            }
        });
        GestureDetector gestures = new GestureDetector(getContext(), new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent e) {
                setControlsShown(!timer.shown());
                if (timer.shown()) update();
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent e) { return true; }
            @Override public boolean onDoubleTapEvent(MotionEvent e) {
                if (e.getActionMasked() != MotionEvent.ACTION_UP) return true;
                int side = DoubleTapSeek.side(e.getX(), getWidth());
                MediaController c = host.controller();
                if (side == 0 || c == null) return true;
                long now = SystemClock.elapsedRealtime();
                if (tapFrom < 0) tapFrom = c.getCurrentPosition();
                long total = taps.tap(now, side);
                c.seekTo(DoubleTapSeek.target(tapFrom, total, duration()));
                tapLabel.setText(taps.label());
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) tapLabel.getLayoutParams();
                lp.gravity = Gravity.CENTER_VERTICAL | (side < 0 ? Gravity.START : Gravity.END);
                lp.setMarginStart(getWidth() / 8);
                lp.setMarginEnd(getWidth() / 8);
                tapLabel.setLayoutParams(lp);
                tapLabel.setVisibility(VISIBLE);
                tapLabel.setScaleX(1.2f); tapLabel.setScaleY(1.2f);
                tapLabel.animate().cancel();
                tapLabel.animate().scaleX(1f).scaleY(1f).setDuration(200).start();
                main.removeCallbacks(clearTapLabel);
                main.postDelayed(clearTapLabel, 700);
                return true;
            }
            @Override public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) {
                if (a == null || b == null) return false;
                float dy = b.getY() - a.getY(), dx = b.getX() - a.getX();
                if (dy > dp(96) && Math.abs(dy) > Math.abs(dx) * 1.5f && vy > 800) { host.exit(); return true; }
                return false;
            }
        });
        touch.setOnTouchListener((v, e) -> {
            scale.onTouchEvent(e);
            if (!scale.isInProgress()) gestures.onTouchEvent(e);
            return true;
        });
        // TalkBack: the controls stay and every gesture has a button.
        touch.setAccessibilityDelegate(new View.AccessibilityDelegate() { });
    }

    /** Small dim time labels under the seek bar at round times (TimeScale.restLabels), drawn at the bar's own x range. */
    private final class TimeLabels extends View {
        private final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        private long duration;
        private int barLeft, barWidth;

        TimeLabels(Context c) {
            super(c);
            paint.setColor(0xb0ffffff);
            paint.setTextSize(9 * getResources().getDisplayMetrics().density);
            paint.setTextAlign(android.graphics.Paint.Align.CENTER);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        void set(long durationMs, int left, int width) {
            if (durationMs == duration && left == barLeft && width == barWidth) return;
            duration = durationMs; barLeft = left; barWidth = width;
            invalidate();
        }

        @Override protected void onDraw(android.graphics.Canvas c) {
            if (duration < 60_000 || barWidth <= 0) return;
            float d = getResources().getDisplayMetrics().density;
            for (TimeScale.Mark m : TimeScale.restLabels(duration, barWidth, 40 * d, 44 * d)) {
                c.drawText(m.label, barLeft + barWidth * m.x, 10 * d, paint);
            }
        }
    }

    // ── small builders ───────────────────────────────────────────────────────

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private TextView text(int sp, int style) {
        TextView t = new TextView(getContext());
        t.setTextColor(0xffffffff);
        t.setTextSize(sp);
        t.setTypeface(Typeface.DEFAULT, style);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.END);
        t.setShadowLayer(dp(3), 0, dp(1), 0xcc000000);
        return t;
    }

    private TextView pillText() {
        TextView t = text(13, Typeface.BOLD);
        t.setShadowLayer(0, 0, 0, 0);
        t.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable g = new GradientDrawable();
        g.setColor(0xb0000000);
        g.setCornerRadius(dp(16));
        t.setBackground(g);
        t.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        return t;
    }

    private ImageButton button(int drawable, String description, Runnable action) {
        ImageButton b = new ImageButton(getContext());
        b.setImageResource(drawable);
        b.setImageTintList(android.content.res.ColorStateList.valueOf(0xffffffff));
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        b.setPadding(dp(10), dp(10), dp(10), dp(10));
        b.setBackground(null);
        b.setContentDescription(description);
        b.setOnClickListener(v -> { timer.touch(SystemClock.elapsedRealtime()); action.run(); });
        return b;
    }

    private FrameLayout tenButton(boolean backwards) {
        FrameLayout box = new FrameLayout(getContext());
        ImageButton b = button(backwards ? R.drawable.daylight_np_replay : R.drawable.daylight_np_forward,
                backwards ? "Back 10 seconds" : "Forward 10 seconds", () -> step(backwards ? -DoubleTapSeek.STEP_MS : DoubleTapSeek.STEP_MS));
        box.addView(b, new FrameLayout.LayoutParams(-1, -1));
        TextView n = text(11, Typeface.BOLD);
        n.setText("10");
        n.setShadowLayer(0, 0, 0, 0);
        n.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        box.addView(n, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        return box;
    }
}
