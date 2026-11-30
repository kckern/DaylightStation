package net.kckern.daylight.shellkit;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;

/** The Games tab's consoles: a full row keeps its own rows; small ones share rows at the end. */
public class ShelfMathTest {
    private static final int T = ShelfMath.TALL, S = ShelfMath.SQUARE, W = ShelfMath.WIDE;

    // NES 1, Super Nintendo 8, Genesis 1, Game Boy 5, Game Boy Color 2: the library on 2026-11-29.
    private static final int[] COUNTS = { 1, 8, 1, 5, 2 };
    private static final int[] SHAPES = { T, W, T, S, S };

    @Test public void tabletEightAcross() {
        ShelfMath.Place[] p = ShelfMath.plan(COUNTS, COUNTS, SHAPES, 8);
        assertEquals("[1:0+1, 0:0+8*, 1:1+1, 2:0+5, 2:5+2]", Arrays.toString(p));
        // Super Nintendo; NES and Genesis (tall boxes); Game Boy and Color (square): five rows become three.
        assertEquals(3, ShelfMath.bands(p));
    }

    @Test public void phoneFourAcross() {
        ShelfMath.Place[] p = ShelfMath.plan(COUNTS, COUNTS, SHAPES, 4);
        // Super Nintendo and Game Boy keep their own rows; NES and Genesis, then Color, share the last.
        assertEquals("[2:0+1, 0:0+4*, 2:1+1, 1:0+4*, 2:2+2]", Arrays.toString(p));
        assertEquals(3, ShelfMath.bands(p));
    }

    @Test public void shapesShareARowOnlyWhenTheyFitTogether() {
        // Tall 3 + 1 fill a row; square 3 does not fit beside them, so it gets its own.
        ShelfMath.Place[] p = ShelfMath.plan(new int[] { 3, 3, 1 }, new int[] { 3, 3, 1 }, new int[] { S, T, T }, 5);
        assertEquals(p[1].band, p[2].band);
        assertNotEquals(p[0].band, p[2].band);
        // Room for both: square 2 and tall 2 merge into one row of four.
        ShelfMath.Place[] q = ShelfMath.plan(new int[] { 2, 2 }, new int[] { 2, 2 }, new int[] { S, T }, 4);
        assertEquals(q[0].band, q[1].band);
    }

    @Test public void aWideHeadingTakesMoreColumnsAndOrderStaysAsGiven() {
        ShelfMath.Place[] p = ShelfMath.plan(new int[] { 1, 1, 1 }, new int[] { 1, 3, 1 }, new int[] { T, T, T }, 4);
        assertEquals("[0:0+1, 0:1+3, 1:0+1]", Arrays.toString(p));
    }

    @Test public void oneColumnAndNothing() {
        assertEquals(0, ShelfMath.bands(ShelfMath.plan(new int[0], new int[0], new int[0], 4)));
        ShelfMath.Place[] p = ShelfMath.plan(new int[] { 2, 1 }, new int[] { 2, 1 }, new int[] { S, S }, 1);
        assertTrue(p[0].own);
        assertTrue("a group of one fills a one-column row", p[1].own);
    }
}
