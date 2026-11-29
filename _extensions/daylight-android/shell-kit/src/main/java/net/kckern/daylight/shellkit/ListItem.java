package net.kckern.daylight.shellkit;

import android.content.Context;
import android.content.res.ColorStateList;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Material 3's list item, in plain Views: an optional leading element (a 24 dp icon or a cover),
 * a headline, an optional supporting line, and an optional trailing element (a chevron, a check,
 * a +). One line is 56 dp tall, two lines 72 dp, three lines 88 dp (M3).
 *
 * <p>Two looks. Flat (the default): no fill, a ripple, 16 dp padding; it belongs in a list whose
 * container lets it reach the page edge on a phone (see {@link #FLAT_INSET_DP}). Boxed: a filled
 * rounded card, for short choices laid out as a grid of boxes (the Services and Capture tabs).
 *
 * <p>The whole item is one button to TalkBack: its parts are hidden and the caller's
 * {@link #describe} (or the headline and supporting line) is what is read.
 */
public final class ListItem extends LinearLayout {
    /** A flat item's own horizontal padding: a list of them is drawn this far into the page margin. */
    public static final int FLAT_INSET_DP = Space.L;

    private final DaylightTheme t;
    private final LinearLayout words;
    private final TextView headline;
    private TextView supporting;
    private View leading, trailing;
    private boolean boxed;
    private boolean passive;
    private int lines = 1;

    public ListItem(Context context, DaylightTheme theme) {
        super(context);
        t = theme;
        setOrientation(HORIZONTAL);
        setGravity(Gravity.CENTER_VERTICAL);
        setFocusable(true);
        setClickable(true);
        words = new LinearLayout(context);
        words.setOrientation(VERTICAL);
        words.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        headline = t.text(context, "", DaylightTheme.Type.BODY, t.ink, true);
        headline.setMaxLines(1);
        headline.setEllipsize(TextUtils.TruncateAt.END);
        headline.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        words.addView(headline);
        addView(words, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1));
        setAccessibilityDelegate(new AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                if (!passive) info.setClassName(Button.class.getName());
            }
        });
        restyle();
    }

    /** The headline (M3 "headline": the item's name). */
    public ListItem headline(CharSequence text) {
        headline.setText(text);
        respeak();
        return this;
    }

    /** The headline in another weight or size (boxed items use LABEL, regular). */
    public ListItem headlineStyle(DaylightTheme.Type type, boolean bold) {
        t.style(headline, type, t.ink, bold);
        headline.setMaxLines(2);
        return this;
    }

    /** A supporting line under the headline, at most {@code maxLines} (1: a two-line item; 2: three-line). */
    public ListItem supporting(CharSequence text, int maxLines) {
        if (supporting == null) {
            supporting = t.text(getContext(), "", DaylightTheme.Type.LABEL, t.inkMuted, false);
            supporting.setEllipsize(TextUtils.TruncateAt.END);
            supporting.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            words.addView(supporting);
        }
        supporting.setText(text);
        supporting.setMaxLines(Math.max(1, maxLines));
        lines = 1 + Math.max(1, maxLines);
        restyle();
        respeak();
        return this;
    }

    /** The supporting line, for a caller that changes it later (null until {@link #supporting} is called). */
    public TextView supportingView() { return supporting; }

    public TextView headlineView() { return headline; }

    /** A view under the words, as wide as they are (a download's progress bar), {@code topDp} below them. */
    public ListItem below(View view, int heightPx, int topDp) {
        view.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LayoutParams lp = new LayoutParams(LayoutParams.MATCH_PARENT, heightPx);
        lp.topMargin = dp(topDp);
        words.addView(view, lp);
        return this;
    }

    /** A 24 dp icon at the start, tinted muted ink (the accent is for primary, selected and progress). */
    public ListItem leadingIcon(int drawable) {
        ImageView icon = new ImageView(getContext());
        icon.setImageResource(drawable);
        icon.setImageTintList(ColorStateList.valueOf(t.inkMuted));
        return leading(icon, 24);
    }

    /** Any view at the start, {@code sizeDp} square (a 56 dp cover, say). */
    public ListItem leading(View view, int sizeDp) {
        if (leading != null) removeView(leading);
        leading = view;
        view.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LayoutParams lp = new LayoutParams(dp(sizeDp), dp(sizeDp));
        lp.setMarginEnd(dp(sizeDp > 40 ? Space.M : Space.L));
        addView(view, 0, lp);
        restyle();
        return this;
    }

    /** A glyph at the end (›, ✓, +), muted. Empty or null for none. */
    public ListItem trailingText(String glyph) {
        if (glyph == null || glyph.isEmpty()) return this;
        TextView cue = t.text(getContext(), glyph, DaylightTheme.Type.TITLE, t.inkMuted, false);
        cue.setGravity(Gravity.CENTER);
        return trailing(cue);
    }

    /** Any view at the end. */
    public ListItem trailing(View view) {
        if (trailing != null) removeView(trailing);
        trailing = view;
        view.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LayoutParams lp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        lp.setMarginStart(dp(Space.S));
        addView(view, lp);
        return this;
    }

    /**
     * A control at the end that stays its own button to TalkBack (a row's Try again), for a
     * {@link #passive} row: the row's words are read as one, then the control.
     */
    public ListItem trailingAction(View control) {
        trailing(control);
        control.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        return this;
    }

    /**
     * A row that shows something (a capture's state, a reading) rather than going somewhere:
     * not a button, no ripple. Its words are still read as one; an action on it is a
     * {@link #trailingAction}.
     */
    public ListItem passive() {
        passive = true;
        setClickable(false);
        setFocusable(false);
        restyle();
        return this;
    }

    /** The trailing view, for a caller that changes it (a game's ✓ becoming +). */
    public View trailingView() { return trailing; }

    /** A filled, rounded box (a grid of short choices) instead of a flat row. */
    public ListItem boxed() { boxed = true; restyle(); return this; }

    public ListItem onClick(Runnable action) { setOnClickListener(v -> action.run()); return this; }

    /** What TalkBack reads for the whole item. */
    public ListItem describe(CharSequence spoken) { explicit = spoken; setContentDescription(spoken); return this; }

    private CharSequence explicit;

    private void respeak() { setContentDescription(explicit != null ? explicit : spoken()); }

    /** "Headline, supporting": the default spoken words. */
    private CharSequence spoken() {
        CharSequence h = headline.getText();
        return supporting == null || supporting.getText().length() == 0 ? h : h + ", " + supporting.getText();
    }

    private void restyle() {
        if (boxed) {
            setMinimumHeight(dp(lines > 1 ? 64 : 48));
            setPaddingRelative(dp(Space.M), dp(Space.S), dp(Space.M), dp(Space.S));
            setBackground(t.pressable(t.round(t.surface, DaylightTheme.Radius.SMALL)));
        } else {
            setMinimumHeight(dp(minHeightDp(lines, leading != null && leadingSizeDp() > 40)));
            setPaddingRelative(dp(FLAT_INSET_DP), dp(Space.S), dp(FLAT_INSET_DP), dp(Space.S));
            setBackground(passive ? null : t.pressable(t.round(0x00000000, DaylightTheme.Radius.MEDIUM)));
        }
    }

    private int leadingSizeDp() {
        if (leading == null || leading.getLayoutParams() == null) return 0;
        return Math.round(leading.getLayoutParams().width / getResources().getDisplayMetrics().density);
    }

    /** M3 heights: one line 56, two lines 72, three lines 88; a 56 dp cover makes at least 72. */
    public static int minHeightDp(int lines, boolean largeLeading) {
        int h = lines >= 3 ? 88 : lines == 2 ? 72 : 56;
        return largeLeading ? Math.max(72, h) : h;
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
