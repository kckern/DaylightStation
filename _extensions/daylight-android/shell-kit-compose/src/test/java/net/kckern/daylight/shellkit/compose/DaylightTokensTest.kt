package net.kckern.daylight.shellkit.compose

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import net.kckern.daylight.shellkit.Motion
import net.kckern.daylight.shellkit.Space
import net.kckern.daylight.shellkit.ThemeColors
import net.kckern.daylight.shellkit.WindowClass
import org.junit.Assert.assertEquals
import org.junit.Test

class DaylightTokensTest {
    private val light = ThemeColors(false, 0xfff4f7f4.toInt(), 0xffffffff.toInt(), 0xff14382f.toInt(),
        0xff125b47.toInt(), 0xff17465a.toInt(), 0xffb3261e.toInt(), 0xff9a4a00.toInt())
    private val dark = ThemeColors(true, 0xff0f1916.toInt(), 0xff18241f.toInt(), 0xffe6f2ec.toInt(),
        0xff4fc99a.toInt(), 0xff8cc3dc.toInt(), 0xfff2b8b5.toInt(), 0xffffb870.toInt())

    @Test fun everyViewRoleIsTheSameColourInTheScheme() {
        for (c in listOf(light, dark, light.withAccent(0xff7a3b1f.toInt()))) {
            val s = DaylightTokens.colorScheme(c)
            assertEquals(Color(c.primary), s.primary)
            assertEquals(Color(c.onPrimary), s.onPrimary)
            assertEquals(Color(c.secondary), s.secondary)
            assertEquals(Color(c.onSecondary), s.onSecondary)
            assertEquals(Color(c.background), s.background)
            assertEquals(Color(c.ink), s.onBackground)
            assertEquals(Color(c.surface), s.surface)
            assertEquals(Color(c.ink), s.onSurface)
            assertEquals(Color(c.surfaceVariant), s.surfaceVariant)
            assertEquals(Color(c.inkMuted), s.onSurfaceVariant)
            assertEquals(Color(c.surfaceContainer), s.surfaceContainer)
            assertEquals(Color(c.surfaceContainerHigh), s.surfaceContainerHigh)
            assertEquals(Color(c.outline), s.outline)
            assertEquals(Color(c.danger), s.error)
            assertEquals(Color(c.scrim), s.scrim)
            assertEquals(Color(c.tile), s.primaryContainer)
            assertEquals(Color(c.attention), s.tertiary)
            assertEquals(Color(c.attentionContainer), s.tertiaryContainer)
        }
    }

    @Test fun surfaceContainersRunFromThePageTowardTheInk() {
        for (c in listOf(light, dark)) {
            val s = DaylightTokens.colorScheme(c)
            val steps = listOf(s.surfaceContainerLow, s.surfaceContainer, s.surfaceContainerHigh)
            val toInk = steps.map { ThemeColors.contrast(it.toArgb(), c.ink) }
            assertEquals("each step is nearer the ink", toInk.sortedDescending(), toInk)
        }
    }

    @Test fun tonalElevationNeverTintsTheSurface() {
        val s = DaylightTokens.colorScheme(light)
        assertEquals(s.surface, s.surfaceTint)
    }

    @Test fun shapesAreTheThreeRadii() {
        val shapes = DaylightTokens.shapes(10f, 16f, 28f)
        assertEquals(10f, corner(shapes.extraSmall), 0.01f)
        assertEquals(10f, corner(shapes.small), 0.01f)
        assertEquals(16f, corner(shapes.medium), 0.01f)
        assertEquals(16f, corner(shapes.large), 0.01f)
        assertEquals(28f, corner(shapes.extraLarge), 0.01f)
    }

    @Test fun spaceIsTheFourDpGrid() {
        assertEquals(Space.XS.dp, DaylightSpace.XS)
        assertEquals(Space.S.dp, DaylightSpace.S)
        assertEquals(Space.M.dp, DaylightSpace.M)
        assertEquals(Space.L.dp, DaylightSpace.L)
        assertEquals(Space.XL.dp, DaylightSpace.XL)
        assertEquals(Space.XXL.dp, DaylightSpace.XXL)
        assertEquals(20.dp, DaylightSpace.grid(5))
    }

    @Test fun motionIsTheViewsCurvesAndDurations() {
        assertEquals(CubicBezierEasing(0.05f, 0.7f, 0.1f, 1f), DaylightMotion.EmphasizedDecelerate)
        assertEquals(CubicBezierEasing(0.3f, 0f, 0.8f, 0.15f), DaylightMotion.EmphasizedAccelerate)
        assertEquals(CubicBezierEasing(0.2f, 0f, 0f, 1f), DaylightMotion.Standard)
        assertEquals(Motion.ENTER_MS, DaylightMotion.enter<Float>().durationMillis)
        assertEquals(Motion.EXIT_MS, DaylightMotion.exit<Float>().durationMillis)
        assertEquals(Motion.MOVE_MS, DaylightMotion.standard<Float>().durationMillis)
        assertEquals(Motion.SHORT_MS, DaylightMotion.short<Float>().durationMillis)
    }

    @Test fun windowClassMarginsAndGutters() {
        assertEquals(16.dp, WindowClass.COMPACT.margin)
        assertEquals(24.dp, WindowClass.MEDIUM.margin)
        assertEquals(12.dp, WindowClass.COMPACT.gutter)
        assertEquals(16.dp, WindowClass.EXPANDED.gutter)
        assertEquals(24.dp, WindowClass.LARGE.gutter)
    }

    private fun corner(shape: androidx.compose.ui.graphics.Shape): Float {
        val rounded = shape as RoundedCornerShape
        return rounded.topStart.toPx(Size(1000f, 1000f), Density(1f))
    }
}
