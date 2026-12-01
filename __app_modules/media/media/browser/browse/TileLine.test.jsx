// The start page's one line of whole tiles: never a partial tile, never a
// sideways scroll; what does not fit is counted under "See all (k)".
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { TileLine, fitCount } from "./TileLine.jsx";

describe('fitCount', () => {
  it('counts whole tiles only, gaps included', () => {
    // 4 × 200 + 3 × 16 = 848 fits in 900; a fifth would need 1064.
    expect(fitCount(Array(9).fill(200), 900, 16)).toBe(4);
    expect(fitCount(Array(9).fill(200), 847, 16)).toBe(3);
    expect(fitCount([300, 150, 150], 620, 10)).toBe(3);
    expect(fitCount([300, 150, 150], 609, 10)).toBe(2);
  });

  it('shows at least one tile, and none when there are none', () => {
    expect(fitCount([500], 300, 16)).toBe(1);
    expect(fitCount([], 300, 16)).toBe(0);
  });
});

describe('TileLine', () => {
  let lineWidth = 900;
  const proto = HTMLElement.prototype;
  const original = { rect: proto.getBoundingClientRect, client: Object.getOwnPropertyDescriptor(proto, 'clientWidth') };
  beforeEach(() => {
    proto.getBoundingClientRect = function rect() {
      // A hidden cell has no box, as in a browser.
      const width = this.classList?.contains('home-line-cell') && !this.hidden ? 200 : 0;
      return { width, height: 100, top: 0, left: 0, right: width, bottom: 100, x: 0, y: 0 };
    };
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return this.classList?.contains('home-line') ? lineWidth : 0; } });
  });
  afterEach(() => {
    proto.getBoundingClientRect = original.rect;
    if (original.client) Object.defineProperty(proto, 'clientWidth', original.client);
    else delete proto.clientWidth;
  });

  const tiles = (n) => Array.from({ length: n }, (_, i) => <div key={i} data-testid={`t-${i}`}>Tile {i}</div>);
  const renderLine = (n, onSeeAll = vi.fn()) => render(
    <MantineProvider><TileLine id="carry-on" title="Carry on" tiles={tiles(n)} onSeeAll={onSeeAll} /></MantineProvider>,
  );

  it('with room for four of nine: four tiles, then "See all (5)"', () => {
    lineWidth = 900;
    const onSeeAll = vi.fn();
    renderLine(9, onSeeAll);
    const cells = [...document.querySelectorAll('.home-line-cell')];
    expect(cells.filter((c) => !c.hidden)).toHaveLength(4);
    expect(cells.slice(4).every((c) => c.hidden)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'See all (5)' }));
    expect(onSeeAll).toHaveBeenCalledWith(5);
  });

  it('with room for all: every tile and no See all', () => {
    lineWidth = 2000;
    renderLine(3);
    expect([...document.querySelectorAll('.home-line-cell')].every((c) => !c.hidden)).toBe(true);
    expect(screen.queryByRole('button', { name: /See all/ })).toBeNull();
  });

  it('never a partial tile: the shown tiles always fit the line', () => {
    for (const width of [199, 216, 431, 432, 650, 1279]) {
      lineWidth = width;
      const { unmount } = renderLine(9);
      const shown = [...document.querySelectorAll('.home-line-cell')].filter((c) => !c.hidden).length;
      expect(shown * 200 + (shown - 1) * 16 <= width || shown === 1).toBe(true);
      expect((shown + 1) * 200 + shown * 16 > width).toBe(true);
      unmount();
    }
  });

  it('a width change re-measures in the observer callback itself, hidden tiles included', () => {
    const observers = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
    try {
      lineWidth = 432; // two tiles
      renderLine(9);
      const shown = () => [...document.querySelectorAll('.home-line-cell')].filter((c) => !c.hidden).length;
      expect(shown()).toBe(2);
      lineWidth = 900; // room for four: the hidden tiles must be measured, not read as 0 px
      act(() => { observers.forEach((o) => o.cb([])); });
      expect(shown()).toBe(4);
      expect(screen.getByRole('button', { name: 'See all (5)' })).toBeInTheDocument();
      lineWidth = 216;
      act(() => { observers.forEach((o) => o.cb([])); });
      expect(shown()).toBe(1);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
