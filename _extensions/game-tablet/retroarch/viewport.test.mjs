import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holeBox, viewport } from './viewport.mjs';

const GENESIS = { x: 18.672, y: 6.852, width: 62.656, height: 83.519 };

test('the hole is the rect as percentages of the whole (stretched) screen', () => {
  assert.deepEqual(holeBox(GENESIS, 1920, 1200), { x: 359, y: 82, width: 1203, height: 1002 });
});

test('position is an offset from centered: a centered hole gives 0,0', () => {
  const v = viewport({ x: 25, y: 25, width: 50, height: 50 }, 1920, 1200);
  assert.deepEqual(v, { custom_viewport_x: 0, custom_viewport_y: 0, custom_viewport_width: 960, custom_viewport_height: 600 });
});

test('Genesis hole on the 1920x1200 tablet', () => {
  // Centered, a 1203x1002 viewport would start at (359, 99); the hole starts at (359, 82).
  assert.deepEqual(viewport(GENESIS, 1920, 1200), { custom_viewport_x: 0, custom_viewport_y: -17, custom_viewport_width: 1203, custom_viewport_height: 1002 });
});

test('a hole left of and above centre gives negative offsets', () => {
  const v = viewport({ x: 0, y: 0, width: 50, height: 50 }, 1000, 1000);
  assert.deepEqual(v, { custom_viewport_x: -250, custom_viewport_y: -250, custom_viewport_width: 500, custom_viewport_height: 500 });
});

test('rejects a rect that is missing a field', () => {
  assert.throws(() => viewport({ x: 1, y: 1, width: 1 }, 1920, 1200), /height/);
});
