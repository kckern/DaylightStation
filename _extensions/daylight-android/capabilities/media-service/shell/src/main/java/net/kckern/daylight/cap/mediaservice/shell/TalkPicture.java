package net.kckern.daylight.cap.mediaservice.shell;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.drawable.Drawable;
import android.view.Gravity;
import android.view.SurfaceView;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.UiTelemetry;

/**
 * A talk's picture docked in Watch and read (spec 7.2): its own {@link SurfaceView} in a frame
 * as wide as the column and as tall as the picture's shape (16:9 until known), the poster (the
 * conference cover) over it until the first frame, the wait, the error with Try again, and the
 * two flat corner icons Hide picture and Fullscreen. A tap on the picture is play/pause (no
 * controls lie over it). The states are {@link VideoStage}'s; NowPlayingActivity attaches the
 * surface (syncVideoSurface) and renders this from the same stage it renders the cover's from.
 * Holds no decisions.
 */
final class TalkPicture extends FrameLayout {
    interface Host {
        void onHide();
        void onFullscreen();
        void onTapPicture();
        void onTryAgain();
    }

    private final SurfaceView surface;
    private final ImageView poster;
    private final ProgressBar spinner;
    private final LinearLayout error;
    private final ImageButton hide, full;
    /** Height over width. */
    private float ratio = 1f / VideoStage.DEFAULT_ASPECT;
    private boolean posterGone;

    TalkPicture(Context c, Host host) {
        super(c);
        setBackgroundColor(0xff000000);
        setClipToOutline(true);
        surface = new SurfaceView(c);
        surface.setVisibility(View.GONE);
        addView(surface, new LayoutParams(-1, -1));
        poster = new ImageView(c);
        poster.setScaleType(ImageView.ScaleType.CENTER_CROP);
        poster.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        addView(poster, new LayoutParams(-1, -1));
        spinner = new ProgressBar(c);
        spinner.setIndeterminate(true);
        spinner.setIndeterminateTintList(ColorStateList.valueOf(0xffffffff));
        spinner.setVisibility(View.GONE);
        addView(spinner, new LayoutParams(dp(40), dp(40), Gravity.CENTER));

        error = new LinearLayout(c);
        error.setOrientation(LinearLayout.VERTICAL);
        error.setGravity(Gravity.CENTER);
        error.setBackgroundColor(0xb0000000);
        error.setVisibility(View.GONE);
        TextView words = new TextView(c);
        words.setText(TextWords.PICTURE_ERROR);
        words.setTextColor(0xffffffff);
        words.setGravity(Gravity.CENTER);
        words.setPadding(dp(Space.L), 0, dp(Space.L), 0);
        error.addView(words);
        TextView retry = Buttons.text(c, TextWords.TRY_AGAIN);
        retry.setTextColor(0xffffffff);
        retry.setContentDescription("Try playing the picture again");
        retry.setOnClickListener(v -> host.onTryAgain());
        UiTelemetry.tag(retry, "video.retry");
        error.addView(retry);
        addView(error, new LayoutParams(-1, -1));

        LinearLayout corner = new LinearLayout(c);
        corner.setOrientation(LinearLayout.HORIZONTAL);
        hide = cornerIcon(c, R.drawable.daylight_np_picture_hide, TextWords.HIDE_PICTURE, host::onHide);
        UiTelemetry.tag(hide, "text.picture.hide");
        full = cornerIcon(c, R.drawable.daylight_np_fullscreen, TextWords.FULLSCREEN, host::onFullscreen);
        UiTelemetry.tag(full, "text.picture.full");
        corner.addView(hide, new LinearLayout.LayoutParams(dp(44), dp(44)));
        corner.addView(full, new LinearLayout.LayoutParams(dp(44), dp(44)));
        LayoutParams clp = new LayoutParams(-2, -2, Gravity.TOP | Gravity.END);
        clp.setMargins(0, dp(Space.XS), dp(Space.XS), 0);
        addView(corner, clp);

        setOnClickListener(v -> host.onTapPicture());
        setContentDescription("Picture. Tap to play or pause");
    }

    private ImageButton cornerIcon(Context c, int drawable, String description, Runnable action) {
        ImageButton b = new ImageButton(c);
        b.setImageResource(drawable);
        b.setImageTintList(ColorStateList.valueOf(0xffffffff));
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        b.setPadding(dp(10), dp(10), dp(10), dp(10));
        // A small dark disc behind the flat icon, so it reads over a bright frame.
        android.graphics.drawable.GradientDrawable disc = new android.graphics.drawable.GradientDrawable();
        disc.setShape(android.graphics.drawable.GradientDrawable.OVAL);
        disc.setColor(0x66000000);
        b.setBackground(disc);
        b.setContentDescription(description);
        b.setOnClickListener(v -> action.run());
        return b;
    }

    SurfaceView surface() { return surface; }

    /** The picture's shape (VideoStage.frameRatio: height over width); laid out again when it changes. */
    void setRatio(float heightOverWidth) {
        if (heightOverWidth <= 0 || Math.abs(heightOverWidth - ratio) < 0.001f) return;
        ratio = heightOverWidth;
        requestLayout();
    }

    void setPoster(Drawable d) {
        if (poster.getDrawable() != d) poster.setImageDrawable(d);
    }

    /** The stage's state: the surface while it shows, the poster until a first frame, the wait, the error. */
    void render(VideoStage.State state) {
        surface.setVisibility(VideoErrors.surfaceShows(state) ? View.VISIBLE : View.GONE);
        spinner.setVisibility(state == VideoStage.State.BUFFERING ? View.VISIBLE : View.GONE);
        error.setVisibility(state == VideoStage.State.ERROR ? View.VISIBLE : View.GONE);
        boolean gone = state == VideoStage.State.PLAYING || state == VideoStage.State.BUFFERING;
        if (gone && !posterGone) {
            posterGone = true;
            poster.animate().cancel();
            poster.animate().alpha(0f).setDuration(220).start();
        } else if (!gone && posterGone) {
            posterGone = false;
            poster.animate().cancel();
            poster.setAlpha(1f);
        }
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int w = MeasureSpec.getSize(widthSpec);
        int h = Math.round(w * ratio);
        // Never taller than half the room it is given: the text keeps the rest (a tall clip in a short window).
        int maxH = MeasureSpec.getMode(heightSpec) == MeasureSpec.UNSPECIFIED ? Integer.MAX_VALUE : MeasureSpec.getSize(heightSpec) / 2;
        if (h > maxH && maxH > 0) h = maxH;
        super.onMeasure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY));
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
