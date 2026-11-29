package net.kckern.daylight.shellkit;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** The design system's tokens and layout maths (__docs/reference/android/design-system.md). */
public class DesignSystemTest {
    @Test public void windowClassesFollowM3Breakpoints() {
        assertEquals(WindowClass.COMPACT, WindowClass.of(0));
        assertEquals(WindowClass.COMPACT, WindowClass.of(411));
        assertEquals(WindowClass.COMPACT, WindowClass.of(599));
        assertEquals(WindowClass.MEDIUM, WindowClass.of(600));
        assertEquals(WindowClass.MEDIUM, WindowClass.of(839));
        assertEquals(WindowClass.EXPANDED, WindowClass.of(840));
        assertEquals(WindowClass.EXPANDED, WindowClass.of(1199));
        // The game tablet in landscape.
        assertEquals(WindowClass.LARGE, WindowClass.of(1280));
        assertEquals(WindowClass.LARGE, WindowClass.of(1599));
        assertEquals(WindowClass.XLARGE, WindowClass.of(1600));
    }

    @Test public void marginsGuttersAndNavigationByClass() {
        assertEquals(16, WindowClass.COMPACT.marginDp());
        assertEquals(24, WindowClass.MEDIUM.marginDp());
        assertEquals(24, WindowClass.XLARGE.marginDp());
        assertEquals(12, WindowClass.COMPACT.gutterDp());
        assertEquals(16, WindowClass.EXPANDED.gutterDp());
        assertEquals(24, WindowClass.LARGE.gutterDp());
        assertFalse(WindowClass.COMPACT.rail());
        assertTrue(WindowClass.MEDIUM.rail());
        assertFalse(WindowClass.MEDIUM.dialogSheets());
        assertTrue(WindowClass.EXPANDED.dialogSheets());
        assertTrue(WindowClass.LARGE.atLeast(WindowClass.EXPANDED));
        assertFalse(WindowClass.MEDIUM.atLeast(WindowClass.EXPANDED));
    }

    @Test public void contentWidthLeavesRailAndMarginsAndCapsWidePages() {
        assertEquals(411 - 32, WindowClass.COMPACT.contentDp(411));
        assertEquals(1280 - 80 - 48, WindowClass.LARGE.contentDp(1280));
        assertEquals(WindowClass.PAGE_MAX_DP, WindowClass.XLARGE.contentDp(2560));
        assertEquals(0, WindowClass.COMPACT.contentDp(10));
    }

    @Test public void columnsFitTheMinimumItemWidth() {
        // A phone's 379 dp of content: two boxes of at least 160 dp with a 12 dp gutter.
        assertEquals(2, WindowClass.COMPACT.columnsFor(379, 160, 4));
        // The tablet's 1152 dp: four boxes (capped), three list items of 320 dp.
        assertEquals(4, WindowClass.LARGE.columnsFor(1152, 160, 4));
        assertEquals(3, WindowClass.LARGE.columnsFor(1152, 320, 3));
        // Never fewer than one, even when one item does not fit.
        assertEquals(1, WindowClass.columns(100, 320, 16, 3));
        // Exactly fits: 2 x 100 + 1 gutter of 10 = 210.
        assertEquals(2, WindowClass.columns(210, 100, 10, 9));
        assertEquals(1, WindowClass.columns(209, 100, 10, 9));
        assertEquals(100, WindowClass.columnWidth(210, 2, 10));
        assertEquals(1, WindowClass.columns(500, 0, 10, 1));
    }

    @Test public void spaceIsTheFourDpGrid() {
        assertEquals(4, Space.XS);
        assertEquals(8, Space.S);
        assertEquals(12, Space.M);
        assertEquals(16, Space.L);
        assertEquals(24, Space.XL);
        assertEquals(32, Space.XXL);
        assertEquals(20, Space.grid(5));
        assertEquals(24, Space.px(1.5f, 16));
        assertEquals(42, Space.px(2.625f, 16));
    }

    @Test public void motionTokensAreM3() {
        assertEquals(400, Motion.ENTER_MS);
        assertEquals(200, Motion.EXIT_MS);
        assertEquals(0.05f, Motion.EMPHASIZED_DECELERATE[0], 0f);
        assertEquals(0.15f, Motion.EMPHASIZED_ACCELERATE[3], 0f);
        assertTrue(Motion.SHORT_MS < Motion.MOVE_MS && Motion.MOVE_MS < Motion.ENTER_MS);
    }

    @Test public void gridFlowsItemsAndGivesHeadingsTheirOwnRow() {
        // heading, 5 items, heading, 1 item, in 2 columns.
        GridMath.Cell[] c = GridMath.plan(new boolean[] { true, false, false, false, false, false, true, false }, 2);
        assertEquals("0:0*", c[0].toString());
        assertEquals("1:0", c[1].toString());
        assertEquals("1:1", c[2].toString());
        assertEquals("2:0", c[3].toString());
        assertEquals("2:1", c[4].toString());
        assertEquals("3:0", c[5].toString());
        // A heading after a short row closes that row.
        assertEquals("4:0*", c[6].toString());
        assertEquals("5:0", c[7].toString());
        assertEquals(6, GridMath.rows(c));
        assertEquals(0, GridMath.rows(GridMath.plan(new boolean[0], 3)));
        assertEquals(1, GridMath.rows(GridMath.plan(new boolean[] { false, false, false }, 4)));
        // Zero columns is treated as one.
        assertEquals("1:0", GridMath.plan(new boolean[] { false, false }, 0)[1].toString());
        assertEquals(2 * (100 + 16), GridMath.columnStart(2, 100, 16));
    }

    @Test public void shelfSettlesOnTheNearestOrTheNextItem() {
        // Items 200 apart: let go at 90 settles on 0, at 110 on 1.
        assertEquals(0, Shelf.snapIndex(90, 200, 0, 6));
        assertEquals(1, Shelf.snapIndex(110, 200, 0, 6));
        // A fling goes one on (or back), a hard fling further, never past the ends.
        assertEquals(1, Shelf.snapIndex(10, 200, 1500, 6));
        assertEquals(1, Shelf.snapIndex(390, 200, -1500, 6));
        assertEquals(0, Shelf.snapIndex(150, 200, -1500, 6));
        assertEquals(3, Shelf.snapIndex(10, 200, 12000, 6));
        assertEquals(5, Shelf.snapIndex(990, 200, 30000, 6));
        assertEquals(0, Shelf.snapIndex(10, 200, -30000, 6));
        assertEquals(0, Shelf.snapIndex(10, 0, 0, 6));
        // Show all adds nothing when every item already fits.
        assertEquals(2, Shelf.fits(379, 160, 12));
    }

    @Test public void sheetFormFollowsTheWindow() {
        assertEquals(AdaptiveSheet.Form.BOTTOM, AdaptiveSheet.formFor(WindowClass.COMPACT));
        assertEquals(AdaptiveSheet.Form.BOTTOM_CAPPED, AdaptiveSheet.formFor(WindowClass.MEDIUM));
        assertEquals(AdaptiveSheet.Form.DIALOG, AdaptiveSheet.formFor(WindowClass.EXPANDED));
        assertEquals(AdaptiveSheet.Form.DIALOG, AdaptiveSheet.formFor(WindowClass.LARGE));
        // An anchored menu stays a card over its control up to MEDIUM; wider, it is the 560 dp dialog.
        assertEquals(AdaptiveSheet.Form.CARD, AdaptiveSheet.shownAs(AdaptiveSheet.Form.CARD, 800));
        assertEquals(AdaptiveSheet.Form.DIALOG, AdaptiveSheet.shownAs(AdaptiveSheet.Form.CARD, 960));
        assertEquals(AdaptiveSheet.Form.DIALOG, AdaptiveSheet.shownAs(AdaptiveSheet.Form.CARD, 1280));
        assertEquals(AdaptiveSheet.Form.BOTTOM, AdaptiveSheet.shownAs(AdaptiveSheet.Form.BOTTOM, 1280));
        assertEquals(-1, AdaptiveSheet.widthDp(AdaptiveSheet.Form.BOTTOM, 411));
        assertEquals(640, AdaptiveSheet.widthDp(AdaptiveSheet.Form.BOTTOM_CAPPED, 800));
        assertEquals(600, AdaptiveSheet.widthDp(AdaptiveSheet.Form.BOTTOM_CAPPED, 600));
        assertEquals(560, AdaptiveSheet.widthDp(AdaptiveSheet.Form.DIALOG, 1280));
    }

    @Test public void navigationSpeaksItsPlace() {
        assertEquals("Play, tab 1 of 5, selected", AdaptiveNav.spoken("Play", 0, 5, true));
        assertEquals("Services, tab 4 of 4", AdaptiveNav.spoken("Services", 3, 4, false));
    }

    @Test public void listItemHeightsAreM3() {
        assertEquals(56, ListItem.minHeightDp(1, false));
        assertEquals(72, ListItem.minHeightDp(2, false));
        assertEquals(88, ListItem.minHeightDp(3, false));
        assertEquals(72, ListItem.minHeightDp(1, true));
    }

    @Test public void surfaceContainersStepFromThePageTowardTheInk() {
        ThemeColors light = new ThemeColors(false, 0xffF4F7F4, 0xffFFFFFF, 0xff14382F, 0xff125B47, 0xff17465A, 0xffB3261E, 0xff9A4A00);
        ThemeColors dark = new ThemeColors(true, 0xff0F1916, 0xff18241F, 0xffE6F2EC, 0xff4FC99A, 0xff8CC3DC, 0xffF2B8B5, 0xffFFB870);
        for (ThemeColors c : new ThemeColors[] { light, dark }) {
            double page = ThemeColors.contrast(c.background, c.ink);
            double container = ThemeColors.contrast(c.surfaceContainer, c.ink);
            double high = ThemeColors.contrast(c.surfaceContainerHigh, c.ink);
            assertTrue(container < page && high < container);
            // Text stays readable on both.
            assertTrue(high > 7);
        }
    }
}
