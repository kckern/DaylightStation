package net.kckern.daylight.shellkit;

import android.content.Context;
import android.widget.FrameLayout;

/**
 * A frame that never grows past a maximum width: given more room it measures at the maximum
 * and its parent places it (centred, or at the start). For content that reads badly stretched
 * across a tablet: a page past {@link WindowClass#PAGE_MAX_DP}, a paragraph or a banner past
 * {@link WindowClass#READABLE_MAX_DP}.
 */
public class MaxWidthFrame extends FrameLayout {
    private int maxPx;

    public MaxWidthFrame(Context context, int maxDp) {
        super(context);
        setMaxWidthDp(maxDp);
    }

    public void setMaxWidthDp(int dp) {
        maxPx = Math.round(dp * getResources().getDisplayMetrics().density);
        requestLayout();
    }

    /**
     * {@code content} as a page column: the window class's side margins (16 dp on a phone,
     * 24 dp wider) and no wider than {@code maxDp} between them, centred. For a single column
     * of reading content (a form, a status list) that would stretch across a tablet. The
     * margins become {@code content}'s own start and end padding (its top and bottom padding
     * are kept) and it does not clip to them, so flat {@link ListItem}s in it can reach into
     * the margin as on the home page. The returned frame fills its parent's width and, in a
     * ScrollView with fillViewport, its height too, so a column that pushes its button to the
     * bottom with a weighted spacer still does.
     */
    public static FrameLayout centred(Context context, android.view.View content, int maxDp) {
        int marginDp = WindowClass.of(context).marginDp();
        int margin = Space.px(context, marginDp);
        content.setPaddingRelative(margin, content.getPaddingTop(), margin, content.getPaddingBottom());
        if (content instanceof android.view.ViewGroup) ((android.view.ViewGroup) content).setClipToPadding(false);
        MaxWidthFrame bounded = new MaxWidthFrame(context, maxDp + 2 * marginDp);
        bounded.addView(content, new FrameLayout.LayoutParams(-1, -1));
        FrameLayout outer = new FrameLayout(context);
        outer.addView(bounded, new FrameLayout.LayoutParams(-1, -1, android.view.Gravity.CENTER_HORIZONTAL));
        return outer;
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int size = MeasureSpec.getSize(widthSpec);
        int mode = MeasureSpec.getMode(widthSpec);
        if (maxPx > 0 && (mode == MeasureSpec.UNSPECIFIED || size > maxPx)) {
            widthSpec = MeasureSpec.makeMeasureSpec(maxPx, mode == MeasureSpec.UNSPECIFIED ? MeasureSpec.AT_MOST : mode);
        }
        super.onMeasure(widthSpec, heightSpec);
    }
}
