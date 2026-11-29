package net.kckern.daylight.shellkit.compose

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.DeviceFontFamilyName
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import net.kckern.daylight.shellkit.DaylightTheme
import net.kckern.daylight.shellkit.R
import net.kckern.daylight.shellkit.ThemeColors
import net.kckern.daylight.shellkit.WindowClass

/**
 * The Daylight theme for a Compose screen: MaterialTheme with the colour scheme, type and
 * shapes of [DaylightTheme], plus the Daylight roles M3 has no slot for ([Daylight.colors]),
 * the seven type roles ([Daylight.type]) and the window class ([Daylight.windowClass]).
 *
 * [theme] defaults to [DaylightTheme.of] the composition's context, read again when the
 * configuration changes, so dark mode, a device file's `theme:` seeds and `theme.mode`
 * (through [DaylightTheme.wrap] in the activity) apply exactly as they do to the Views.
 * A screen about one piece of media passes `theme.withAccent(cover)`.
 */
@Composable
fun DaylightComposeTheme(
    theme: DaylightTheme? = null,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val resolved = theme ?: remember(context, configuration) { DaylightTheme.of(context) }
    val density = LocalDensity.current.density
    val familyName = remember(context) { context.getString(R.string.daylight_font_family) }
    val type = remember(resolved, familyName) { DaylightTypeScale(resolved, familyName) }
    val windowClass = WindowClass.of(configuration.screenWidthDp)
    MaterialTheme(
        colorScheme = remember(resolved) { DaylightTokens.colorScheme(resolved.colors) },
        typography = remember(type) { type.typography() },
        shapes = remember(resolved, density) {
            DaylightTokens.shapes(
                resolved.radius(DaylightTheme.Radius.SMALL) / density,
                resolved.radius(DaylightTheme.Radius.MEDIUM) / density,
                resolved.radius(DaylightTheme.Radius.LARGE) / density,
            )
        },
    ) {
        CompositionLocalProvider(
            LocalDaylightTheme provides resolved,
            LocalDaylightColors provides remember(resolved) { DaylightColors(resolved.colors) },
            LocalDaylightType provides type,
            LocalWindowClass provides windowClass,
            content = content,
        )
    }
}

/** What a Daylight Compose screen reads, as `MaterialTheme` is read. */
object Daylight {
    /** The View-side theme object, for a value only it has. */
    val theme: DaylightTheme
        @Composable @ReadOnlyComposable get() = LocalDaylightTheme.current

    /** Every Daylight colour, including the roles M3 has no slot for. */
    val colors: DaylightColors
        @Composable @ReadOnlyComposable get() = LocalDaylightColors.current

    /** The seven type roles of [DaylightTheme.Type]. */
    val type: DaylightTypeScale
        @Composable @ReadOnlyComposable get() = LocalDaylightType.current

    /** The window class of the composition's window, read on every configuration change. */
    val windowClass: WindowClass
        @Composable @ReadOnlyComposable get() = LocalWindowClass.current
}

/** [ThemeColors] as Compose colours, every role by its View name. */
@Immutable
class DaylightColors(val source: ThemeColors) {
    val dark: Boolean get() = source.dark
    val background = Color(source.background)
    val surface = Color(source.surface)
    val surfaceVariant = Color(source.surfaceVariant)
    val surfaceContainer = Color(source.surfaceContainer)
    val surfaceContainerHigh = Color(source.surfaceContainerHigh)
    val tile = Color(source.tile)
    val ink = Color(source.ink)
    val inkMuted = Color(source.inkMuted)
    val outline = Color(source.outline)
    val primary = Color(source.primary)
    val onPrimary = Color(source.onPrimary)
    val secondary = Color(source.secondary)
    val onSecondary = Color(source.onSecondary)
    val danger = Color(source.danger)
    val attention = Color(source.attention)
    val attentionContainer = Color(source.attentionContainer)
    val disabled = Color(source.disabled)
    val ripple = Color(source.ripple)
    val scrim = Color(source.scrim)
    val track = Color(source.track)
    val trackBuffered = Color(source.trackBuffered)
}

/**
 * The seven [DaylightTheme.Type] roles as text styles, in the household font at the sizes
 * the Views read (`daylight_type_*`). Metrics follow a TextView's: the font's own line
 * height, font padding included, no letter spacing, so a line of text sits where the View
 * puts it. The family is the system family named by `daylight_font_family`, with its real
 * bold face: a family made from one Typeface draws FontWeight.Bold in the regular face.
 */
@Immutable
class DaylightTypeScale(theme: DaylightTheme, familyName: String) {
    val family: FontFamily = FontFamily(
        Font(DeviceFontFamilyName(familyName), FontWeight.Normal),
        Font(DeviceFontFamilyName(familyName), FontWeight.Bold),
    )
    val numeral = style(theme, DaylightTheme.Type.NUMERAL)
    val display = style(theme, DaylightTheme.Type.DISPLAY)
    val headline = style(theme, DaylightTheme.Type.HEADLINE)
    val title = style(theme, DaylightTheme.Type.TITLE)
    val body = style(theme, DaylightTheme.Type.BODY)
    val label = style(theme, DaylightTheme.Type.LABEL)
    val caption = style(theme, DaylightTheme.Type.CAPTION)

    /** [role] in bold, as `DaylightTheme.style(view, role, color, true)`. */
    fun bold(role: TextStyle): TextStyle = role.copy(fontWeight = FontWeight.Bold)

    /**
     * M3's fifteen slots from the seven roles, for the stock components: display from
     * NUMERAL and DISPLAY, headline from DISPLAY and HEADLINE, title from TITLE, BODY and
     * LABEL in bold, body from BODY, LABEL and CAPTION, label (buttons, chips) from LABEL and
     * CAPTION in bold as Buttons draws them.
     */
    fun typography(): Typography = Typography(
        displayLarge = numeral,
        displayMedium = numeral,
        displaySmall = display,
        headlineLarge = display,
        headlineMedium = headline,
        headlineSmall = headline,
        titleLarge = title,
        titleMedium = bold(body),
        titleSmall = bold(label),
        bodyLarge = body,
        bodyMedium = label,
        bodySmall = caption,
        labelLarge = bold(label),
        labelMedium = bold(caption),
        labelSmall = caption,
    )

    private fun style(theme: DaylightTheme, role: DaylightTheme.Type) = TextStyle(
        fontFamily = family,
        fontWeight = FontWeight.Normal,
        fontSize = theme.size(role).sp,
        letterSpacing = 0.sp,
        platformStyle = PlatformTextStyle(includeFontPadding = true),
    )
}

private val LocalDaylightTheme = staticCompositionLocalOf<DaylightTheme> {
    error("Daylight.theme read outside DaylightComposeTheme")
}
private val LocalDaylightColors = staticCompositionLocalOf<DaylightColors> {
    error("Daylight.colors read outside DaylightComposeTheme")
}
private val LocalDaylightType = staticCompositionLocalOf<DaylightTypeScale> {
    error("Daylight.type read outside DaylightComposeTheme")
}
private val LocalWindowClass = staticCompositionLocalOf { WindowClass.COMPACT }
