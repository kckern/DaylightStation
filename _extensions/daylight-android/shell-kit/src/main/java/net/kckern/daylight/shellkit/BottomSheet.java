package net.kckern.daylight.shellkit;

import android.app.Activity;
import android.view.View;
import android.widget.LinearLayout;

/**
 * The media screens' modal sheet (design sweep D17): the item sheet, the Play on picker and the
 * speed sheet are built on it. It is an {@link AdaptiveSheet}, so it takes the window class's
 * form: a full-width bottom sheet with a grab bar on a phone (COMPACT), a bottom sheet at most
 * 640 dp wide and centred on a MEDIUM window, a centred dialog from EXPANDED up. A sheet closes
 * on a swipe down, a tap outside or Back; a dialog on a tap outside or Back.
 *
 * <p>{@link #anchorAbove} turns it into a compact card over a control (the speed sheet over
 * the speed button): rounded on all corners, inset from the edges, its bottom just above
 * the control when it fits there.
 *
 * <p>What this adds to {@link AdaptiveSheet} is the register of open sheets per screen
 * ({@link #anyOpen}, {@link #dismissAll}). {@link #dismiss} is safe to call at any time, also
 * while the sheet is closing or closed.
 */
public final class BottomSheet {
    private final Activity activity;
    private final AdaptiveSheet sheet;

    public BottomSheet(Activity activity) {
        this.activity = activity;
        sheet = new AdaptiveSheet(activity);
    }

    /** The column the sheet's content goes in. */
    public LinearLayout body() { return sheet.body(); }

    public DaylightTheme theme() { return sheet.theme(); }

    public BottomSheet onDismiss(Runnable r) { sheet.onDismiss(r); return this; }

    /** A compact card whose bottom sits just above {@code control} (when there is room). */
    public BottomSheet anchorAbove(View control) { sheet.anchorAbove(control); return this; }

    /** The form it will be (or is) shown in. */
    public AdaptiveSheet.Form form() { return sheet.form(); }

    private static final java.util.List<java.lang.ref.WeakReference<BottomSheet>> OPEN = new java.util.ArrayList<>();

    /** Whether a sheet of this screen is up (the fullscreen controls stay while one is). */
    public static boolean anyOpen(Activity a) {
        synchronized (OPEN) {
            for (java.lang.ref.WeakReference<BottomSheet> r : OPEN) {
                BottomSheet b = r.get();
                if (b != null && b.activity == a && b.showing()) return true;
            }
        }
        return false;
    }

    /** Closes every sheet of this screen that is up (the screen went into a small window: nothing is left over it). */
    public static void dismissAll(Activity a) {
        java.util.List<BottomSheet> shown = new java.util.ArrayList<>();
        synchronized (OPEN) {
            for (java.util.Iterator<java.lang.ref.WeakReference<BottomSheet>> i = OPEN.iterator(); i.hasNext(); ) {
                BottomSheet b = i.next().get();
                if (b == null || !b.showing()) { i.remove(); continue; }
                if (b.activity == a) shown.add(b);
            }
        }
        for (BottomSheet b : shown) b.dismiss();
    }

    public void show() {
        synchronized (OPEN) { OPEN.add(new java.lang.ref.WeakReference<>(this)); }
        sheet.show();
    }

    public void dismiss() { sheet.dismiss(); }

    public boolean showing() { return sheet.showing(); }
}
