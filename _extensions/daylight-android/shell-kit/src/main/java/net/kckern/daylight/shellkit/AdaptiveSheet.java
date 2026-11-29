package net.kckern.daylight.shellkit;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.ScrollView;

/**
 * The app's one modal surface, shaped by the window (Material 3): a bottom sheet the width of a
 * phone (COMPACT), a bottom sheet no wider than 640 dp centred on a MEDIUM window, and a centred
 * dialog from EXPANDED up, where a sheet pinned to the bottom of a wide screen would put its
 * choices far from where the eye is. Sheets have a grab bar and close on a swipe down; every
 * form closes on a tap outside or Back.
 *
 * <p>{@link #anchorAbove} makes a compact card over a control instead (the speed sheet over the
 * speed button). The home screen's {@code Sheet} and shell-kit's {@link BottomSheet} (the item
 * sheet, Play on, speed) are built on it. {@link #dismiss} is safe to call at any time, also
 * while the sheet is already closing or closed, or its screen is going away.
 */
public final class AdaptiveSheet {
    /** How the sheet is drawn. */
    public enum Form {
        /** Full width, from the bottom (COMPACT). */
        BOTTOM,
        /** From the bottom, at most 640 dp wide and centred (MEDIUM). */
        BOTTOM_CAPPED,
        /** A centred dialog, 560 dp wide (EXPANDED and up). */
        DIALOG,
        /** A card just above (or below) a control. */
        CARD
    }

    /** The form for a window class (no anchor). */
    public static Form formFor(WindowClass wc) {
        if (wc.dialogSheets()) return Form.DIALOG;
        return wc == WindowClass.COMPACT ? Form.BOTTOM : Form.BOTTOM_CAPPED;
    }

    /** The sheet's width in dp for {@code form} on a window {@code windowDp} wide; -1 for the full width. */
    public static int widthDp(Form form, int windowDp) {
        switch (form) {
            case BOTTOM_CAPPED: return Math.min(windowDp, WindowClass.SHEET_MAX_DP);
            case DIALOG: return Math.min(WindowClass.DIALOG_DP, windowDp - 2 * Space.XL);
            default: return -1;
        }
    }

    /**
     * Draws an activity whose window floats (a Theme.Daylight.Dialog screen: the recorder, the
     * text input, the photo review, the widget's playlist chooser) in the form its window class
     * gives: a bottom sheet across a phone, a bottom sheet at most 640 dp wide on a MEDIUM
     * window, a centred 560 dp dialog from EXPANDED up. The window's content is filled with
     * {@code fillColor} and clipped to the form's corners (top corners for a sheet, all four for
     * a dialog), so an overlay a screen adds later is clipped too. There is no grab bar and no
     * drag: what closing such a screen means (keep a draft, discard it) is its own close control
     * and Back. Call it after {@code setContentView}, and again after a configuration change
     * the activity handles itself; calling it again is harmless.
     *
     * @param fullHeight the screen is a list to scroll (the playlist chooser): a sheet takes the
     *     window's height less 32 dp at the top, a dialog the height less 32 dp above and below
     * @return the form it was drawn in
     */
    public static Form presentActivity(Activity activity, int fillColor, boolean fullHeight) {
        WindowClass wc = WindowClass.of(activity);
        Form form = formFor(wc);
        Window w = activity.getWindow();
        DaylightTheme t = DaylightTheme.of(activity);
        float density = activity.getResources().getDisplayMetrics().density;
        int windowDp = activity.getResources().getConfiguration().screenWidthDp;
        int screenH = activity.getResources().getDisplayMetrics().heightPixels;
        w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        w.setDimAmount(0.45f);
        boolean dialogForm = form == Form.DIALOG;
        int width = widthDp(form, windowDp);
        int widthPx = width < 0 ? WindowManager.LayoutParams.MATCH_PARENT : Math.round(width * density);
        int heightPx = !fullHeight ? WindowManager.LayoutParams.WRAP_CONTENT
                : screenH - Math.round((dialogForm ? 2 * Space.XXL : Space.XXL) * density);
        w.setWindowAnimations(dialogForm ? android.R.style.Animation_Dialog : android.R.style.Animation_InputMethod);
        w.setGravity(dialogForm ? Gravity.CENTER : Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        w.setLayout(widthPx, heightPx);
        w.getDecorView().setPadding(0, 0, 0, 0);
        View content = activity.findViewById(android.R.id.content);
        if (content != null) {
            float r = t.radius(DaylightTheme.Radius.LARGE);
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(fillColor);
            bg.setCornerRadii(dialogForm ? new float[] { r, r, r, r, r, r, r, r } : new float[] { r, r, r, r, 0, 0, 0, 0 });
            content.setBackground(bg);
            content.setClipToOutline(true);
        }
        return form;
    }

    private final Activity activity;
    private final DaylightTheme t;
    private final Dialog dialog;
    private final Panel panel;
    private final View handle;
    private final LinearLayout body;
    private final int fill;
    private Form form;
    private View anchor;
    private Runnable dismissed;

    /** A sheet on the theme's surface color. */
    public AdaptiveSheet(Activity activity) { this(activity, DaylightTheme.of(activity).surface); }

    /** A sheet on {@code fillColor} (the home's sheets sit on the page color, with white cards on them). */
    public AdaptiveSheet(Activity activity, int fillColor) {
        this.activity = activity;
        t = DaylightTheme.of(activity);
        fill = fillColor;
        form = formFor(WindowClass.of(activity));
        dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        panel = new Panel(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        handle = new View(activity);
        handle.setBackground(DaylightTheme.round(DaylightTheme.withAlpha(t.inkMuted, 0x66), dp(2)));
        handle.setContentDescription("Drag down to close");
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(dp(32), dp(4));
        hp.gravity = Gravity.CENTER_HORIZONTAL;
        hp.bottomMargin = dp(Space.S);
        panel.addView(handle, hp);
        body = new LinearLayout(activity);
        body.setOrientation(LinearLayout.VERTICAL);
        panel.addView(body, new LinearLayout.LayoutParams(-1, -2));
        dialog.setContentView(panel);
        dialog.setCanceledOnTouchOutside(true);
        dialog.setOnDismissListener(d -> { if (dismissed != null) dismissed.run(); });
        shape();
    }

    /** The column the sheet's content goes in (no side padding: the caller's rows set their own). */
    public LinearLayout body() { return body; }

    public DaylightTheme theme() { return t; }

    /** The form it will be (or is) shown in. */
    public Form form() { return form; }

    /** Whether it is a centred dialog (a caller pads its content as a dialog's: 24 dp). */
    public boolean dialogForm() { return form == Form.DIALOG; }

    public AdaptiveSheet onDismiss(Runnable r) { dismissed = r; return this; }

    /** A compact card whose bottom sits just above {@code control} (when there is room). */
    public AdaptiveSheet anchorAbove(View control) { anchor = control; form = Form.CARD; shape(); return this; }

    private void shape() {
        boolean sheet = form == Form.BOTTOM || form == Form.BOTTOM_CAPPED;
        float r = t.radius(DaylightTheme.Radius.LARGE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(fill);
        bg.setCornerRadii(sheet ? new float[] { r, r, r, r, 0, 0, 0, 0 } : new float[] { r, r, r, r, r, r, r, r });
        panel.setBackground(bg);
        handle.setVisibility(sheet ? View.VISIBLE : View.GONE);
        // The same space above the content in every form: a grab bar's 20 dp, or a dialog's.
        panel.setPadding(0, dp(sheet ? Space.S : Space.XL - Space.XS), 0, dp(Space.M));
    }

    /**
     * The form a sheet is shown in on a window this wide. An anchored card (a menu over its
     * control) is the centred dialog from EXPANDED up: on a wide window a card the width of
     * a bottom sheet floating over a far corner reads as neither a menu nor a dialog. Pure.
     */
    public static Form shownAs(Form form, int windowDp) {
        return form == Form.CARD && WindowClass.of(windowDp).dialogSheets() ? Form.DIALOG : form;
    }

    public void show() {
        Window w = dialog.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            w.setDimAmount(0.45f);
            w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            int windowDp = activity.getResources().getConfiguration().screenWidthDp;
            Form shown = shownAs(form, windowDp);
            if (shown == Form.CARD && anchor != null && anchor.isAttachedToWindow()) {
                placeOverAnchor(w);
            } else if (shown == Form.DIALOG) {
                w.setWindowAnimations(android.R.style.Animation_Dialog);
                w.setGravity(Gravity.CENTER);
                w.setLayout(dp(widthDp(form, windowDp)), WindowManager.LayoutParams.WRAP_CONTENT);
                w.getDecorView().setPadding(0, 0, 0, 0);
                capHeight(w);
            } else {
                w.setWindowAnimations(android.R.style.Animation_InputMethod);
                w.setGravity(Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
                int width = widthDp(form == Form.CARD ? Form.BOTTOM : form, windowDp);
                w.setLayout(width < 0 ? WindowManager.LayoutParams.MATCH_PARENT : dp(width), WindowManager.LayoutParams.WRAP_CONTENT);
                w.getDecorView().setPadding(0, 0, 0, 0);
            }
        }
        dialog.show();
    }

    /** A dialog is never taller than the window less 32 dp above and below (a long list inside brings its own ScrollView). */
    private void capHeight(Window w) {
        if (body.getParent() != panel) return;
        int maxH = activity.getResources().getDisplayMetrics().heightPixels - dp(2 * Space.XXL);
        panel.setMaxHeightPx(maxH);
    }

    private void placeOverAnchor(Window w) {
        w.setWindowAnimations(android.R.style.Animation_InputMethod);
        int[] at = new int[2];
        anchor.getLocationOnScreen(at);
        int screenH = activity.getResources().getDisplayMetrics().heightPixels;
        WindowManager.LayoutParams lp = w.getAttributes();
        int windowDp = activity.getResources().getConfiguration().screenWidthDp;
        // A card no wider than a capped sheet: on a tablet it is not a strip across the screen.
        lp.width = windowDp >= 600 ? dp(WindowClass.SHEET_MAX_DP) : WindowManager.LayoutParams.MATCH_PARENT;
        lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
        if (at[1] > screenH / 2) {
            // A control low on the screen: the card's bottom sits a little over its top.
            lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
            lp.y = Math.max(dp(8), screenH - at[1] + dp(8));
        } else {
            // High on the screen (a page's action row): the card hangs just under it.
            Rect frame = new Rect();
            activity.getWindow().getDecorView().getWindowVisibleDisplayFrame(frame);
            lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            lp.y = Math.max(0, at[1] + anchor.getHeight() + dp(4) - frame.top);
        }
        w.setAttributes(lp);
        w.getDecorView().setPadding(dp(12), 0, dp(12), 0);
    }

    public void dismiss() {
        if (!dialog.isShowing()) return;
        try { dialog.dismiss(); }
        catch (IllegalArgumentException gone) { }   // its window went with a screen being torn down
    }

    public boolean showing() { return dialog.isShowing(); }

    private int dp(int v) { return Math.round(v * activity.getResources().getDisplayMetrics().density); }

    /**
     * The panel: as a bottom sheet it follows a finger dragging down (from anywhere on it, rows
     * included, once the move is clearly vertical) and closes past a third of its height or on
     * a fling. A dialog or a card does not drag.
     */
    private final class Panel extends LinearLayout {
        private float downY, downX;
        private long downAt;
        private final int slop;
        private int maxHeightPx;

        Panel(Activity a) {
            super(a);
            slop = ViewConfiguration.get(a).getScaledTouchSlop();
        }

        void setMaxHeightPx(int px) { maxHeightPx = px; requestLayout(); }

        @Override protected void onMeasure(int widthSpec, int heightSpec) {
            if (maxHeightPx > 0) {
                int size = MeasureSpec.getSize(heightSpec);
                int mode = MeasureSpec.getMode(heightSpec);
                if (mode == MeasureSpec.UNSPECIFIED || size > maxHeightPx) heightSpec = MeasureSpec.makeMeasureSpec(maxHeightPx, MeasureSpec.AT_MOST);
            }
            super.onMeasure(widthSpec, heightSpec);
        }

        private boolean drags() { return form == Form.BOTTOM || form == Form.BOTTOM_CAPPED; }

        @Override public boolean onInterceptTouchEvent(MotionEvent e) {
            if (!drags()) return false;
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downY = e.getRawY(); downX = e.getRawX(); downAt = e.getEventTime();
                    return false;
                case MotionEvent.ACTION_MOVE: {
                    float dy = e.getRawY() - downY, dx = Math.abs(e.getRawX() - downX);
                    return dy > slop * 2 && dy > dx * 1.5f && !scrolledChild(this);
                }
                default: return false;
            }
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (!drags()) return super.onTouchEvent(e);
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downY = e.getRawY(); downAt = e.getEventTime();
                    return true;
                case MotionEvent.ACTION_MOVE:
                    setTranslationY(Math.max(0, e.getRawY() - downY));
                    return true;
                case MotionEvent.ACTION_UP: {
                    float dy = e.getRawY() - downY;
                    long ms = Math.max(1, e.getEventTime() - downAt);
                    boolean fling = dy / ms > 1.2f && dy > dp(24);
                    if (dy > getHeight() / 3f || fling) {
                        animate().translationY(getHeight()).setDuration(Motion.EXIT_MS).setInterpolator(Motion.exit())
                                .withEndAction(AdaptiveSheet.this::dismiss).start();
                    } else {
                        animate().translationY(0).setDuration(Motion.SHORT_MS).setInterpolator(Motion.standard()).start();
                    }
                    return true;
                }
                case MotionEvent.ACTION_CANCEL:
                    animate().translationY(0).setDuration(Motion.SHORT_MS).start();
                    return true;
                default: return true;
            }
        }

        /** A scrolling list inside that is not at its top: its own scroll wins over the drag. */
        private boolean scrolledChild(ViewGroup g) {
            for (int i = 0; i < g.getChildCount(); i++) {
                View c = g.getChildAt(i);
                if (c instanceof ScrollView && c.canScrollVertically(-1)) return true;
                if (c instanceof ViewGroup && scrolledChild((ViewGroup) c)) return true;
            }
            return false;
        }
    }
}
