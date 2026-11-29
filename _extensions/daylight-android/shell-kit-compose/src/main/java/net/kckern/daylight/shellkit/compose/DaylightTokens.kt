package net.kckern.daylight.shellkit.compose

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.tween
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import net.kckern.daylight.shellkit.Motion
import net.kckern.daylight.shellkit.Space
import net.kckern.daylight.shellkit.ThemeColors
import net.kckern.daylight.shellkit.WindowClass

/**
 * The Views design system's tokens as Compose values, one to one, so a Compose screen and a
 * View screen built from the same tokens look the same (__docs/reference/android/design-system.md,
 * "Compose"). Everything here is pure: the values come from [ThemeColors], [Space], [Motion]
 * and [WindowClass], never from a second copy of the numbers. JVM-tested.
 */
object DaylightTokens {

    /**
     * Material 3's colour roles from the Daylight palette. Roles the Views have are the same
     * colour; the few M3 roles with no View counterpart are the nearest Daylight colour
     * (a container is the tile or a step toward the ink), never a new one. The surface tint
     * is the surface itself, so tonal elevation never shifts a colour the Views draw flat.
     */
    fun colorScheme(c: ThemeColors): ColorScheme {
        val primary = Color(c.primary)
        val surface = Color(c.surface)
        val ink = Color(c.ink)
        val muted = Color(c.inkMuted)
        val danger = Color(c.danger)
        val errorContainer = Color(ThemeColors.mix(c.surface, c.danger, if (c.dark) 0.22 else 0.14))
        // Every role is given, so light or dark defaults never show through.
        return lightColorScheme(
            primary = primary,
            onPrimary = Color(c.onPrimary),
            primaryContainer = Color(c.tile),
            onPrimaryContainer = ink,
            inversePrimary = primary,
            secondary = Color(c.secondary),
            onSecondary = Color(c.onSecondary),
            secondaryContainer = Color(c.surfaceVariant),
            onSecondaryContainer = ink,
            tertiary = Color(c.attention),
            onTertiary = Color(ThemeColors.readableOn(c.attention)),
            tertiaryContainer = Color(c.attentionContainer),
            onTertiaryContainer = ink,
            background = Color(c.background),
            onBackground = ink,
            surface = surface,
            onSurface = ink,
            surfaceVariant = Color(c.surfaceVariant),
            onSurfaceVariant = muted,
            surfaceTint = surface,
            inverseSurface = ink,
            inverseOnSurface = Color(c.background),
            error = danger,
            onError = Color(ThemeColors.readableOn(c.danger)),
            errorContainer = errorContainer,
            onErrorContainer = ink,
            outline = Color(c.outline),
            outlineVariant = Color(c.outline),
            scrim = Color(c.scrim),
            surfaceBright = surface,
            surfaceContainer = Color(c.surfaceContainer),
            surfaceContainerHigh = Color(c.surfaceContainerHigh),
            surfaceContainerHighest = Color(c.surfaceVariant),
            surfaceContainerLow = Color(c.background),
            surfaceContainerLowest = surface,
            surfaceDim = Color(c.background),
        )
    }

    /**
     * M3's five shape sizes from the three Daylight radii (in dp): rows and boxes are SMALL,
     * cards and tiles MEDIUM, sheets and dialogs LARGE (M3 draws dialogs and sheets with
     * extraLarge, cards with medium).
     */
    fun shapes(smallDp: Float, mediumDp: Float, largeDp: Float): Shapes = Shapes(
        extraSmall = RoundedCornerShape(smallDp.dp),
        small = RoundedCornerShape(smallDp.dp),
        medium = RoundedCornerShape(mediumDp.dp),
        large = RoundedCornerShape(mediumDp.dp),
        extraLarge = RoundedCornerShape(largeDp.dp),
    )
}

/** [Space]'s steps as Dp. */
object DaylightSpace {
    val XS: Dp = Space.XS.dp
    val S: Dp = Space.S.dp
    val M: Dp = Space.M.dp
    val L: Dp = Space.L.dp
    val XL: Dp = Space.XL.dp
    val XXL: Dp = Space.XXL.dp

    /** [steps] steps of the 4 dp grid. */
    fun grid(steps: Int): Dp = Space.grid(steps).dp
}

/** [Motion]'s curves and durations as Compose easing and tween specs. */
object DaylightMotion {
    val EmphasizedDecelerate = easing(Motion.EMPHASIZED_DECELERATE)
    val EmphasizedAccelerate = easing(Motion.EMPHASIZED_ACCELERATE)
    val Standard = easing(Motion.STANDARD)

    /** Arriving: emphasized decelerate over [Motion.ENTER_MS]. */
    fun <T> enter(): TweenSpec<T> = tween(Motion.ENTER_MS, easing = EmphasizedDecelerate)
    /** Leaving: emphasized accelerate over [Motion.EXIT_MS]. */
    fun <T> exit(): TweenSpec<T> = tween(Motion.EXIT_MS, easing = EmphasizedAccelerate)
    /** Moving within the screen: standard over [Motion.MOVE_MS]. */
    fun <T> standard(): TweenSpec<T> = tween(Motion.MOVE_MS, easing = Standard)
    /** A state change: standard over [Motion.SHORT_MS]. */
    fun <T> short(): TweenSpec<T> = tween(Motion.SHORT_MS, easing = Standard)

    private fun easing(c: FloatArray) = CubicBezierEasing(c[0], c[1], c[2], c[3])
}

/** The page's side margin for this class, as Dp. */
val WindowClass.margin: Dp get() = marginDp().dp

/** The space between items in a grid or a shelf for this class, as Dp. */
val WindowClass.gutter: Dp get() = gutterDp().dp
