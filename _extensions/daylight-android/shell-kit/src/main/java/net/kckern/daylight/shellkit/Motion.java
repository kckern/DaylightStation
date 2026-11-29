package net.kckern.daylight.shellkit;

import android.view.animation.Interpolator;
import android.view.animation.PathInterpolator;

/**
 * Motion tokens (Material 3 easing and duration). Something arriving on screen eases in with
 * EMPHASIZED_DECELERATE over {@link #ENTER_MS}; something leaving with EMPHASIZED_ACCELERATE over
 * {@link #EXIT_MS}; something moving within the screen with STANDARD over {@link #MOVE_MS}.
 *
 * <p>M3 Expressive prefers springs. The platform's springs are androidx DynamicAnimation,
 * which this build does not carry, so the curves below stand in; a Compose migration maps
 * them to spring specs one for one (see the design-system reference).
 */
public final class Motion {
    private Motion() { }

    /** Short state changes: a ripple, a selected indicator, a chip. */
    public static final int SHORT_MS = 150;
    /** Moving within the screen: a tab's page sliding, a shelf settling on an item. */
    public static final int MOVE_MS = 250;
    /** Arriving: a sheet rising, a page coming in. */
    public static final int ENTER_MS = 400;
    /** Leaving: a sheet going down. */
    public static final int EXIT_MS = 200;

    /** M3 emphasized decelerate: cubic-bezier(0.05, 0.7, 0.1, 1.0). */
    public static final float[] EMPHASIZED_DECELERATE = { 0.05f, 0.7f, 0.1f, 1f };
    /** M3 emphasized accelerate: cubic-bezier(0.3, 0.0, 0.8, 0.15). */
    public static final float[] EMPHASIZED_ACCELERATE = { 0.3f, 0f, 0.8f, 0.15f };
    /** M3 standard: cubic-bezier(0.2, 0.0, 0.0, 1.0). */
    public static final float[] STANDARD = { 0.2f, 0f, 0f, 1f };

    public static Interpolator enter() { return curve(EMPHASIZED_DECELERATE); }
    public static Interpolator exit() { return curve(EMPHASIZED_ACCELERATE); }
    public static Interpolator standard() { return curve(STANDARD); }

    private static Interpolator curve(float[] c) { return new PathInterpolator(c[0], c[1], c[2], c[3]); }
}
