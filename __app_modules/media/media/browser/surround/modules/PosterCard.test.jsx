// __app_modules/media/media/browser/surround/modules/PosterCard.test.jsx
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
import PosterCard, { POSTER_FACT_INTERVAL_MS } from './PosterCard.jsx';
import { POSTER_FALLBACK_SIZE } from './posterImage.js';
import * as moduleKit from '../../../../../../__capabilities/playback/browser/surround-module-kit.mjs';

vi.mock('../../../../../../__capabilities/playback/browser/surround-module-kit.mjs', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, assetUrl: vi.fn(real.assetUrl) };
});
import { SURROUND_BUILTIN_MODULES } from '../builtins.js';
import { getSurroundRegistry } from '../../../../../../__capabilities/playback/browser/surround-registry.mjs';

const DATA = {
  contentId: 'plex:1001',
  piece: { title: 'A Winter Concert', year: 2008, performance: 'Guest Singer · Guest Narrator, narrator' },
  facts: ['First fact.', 'Second fact.'],
  composer: { name: 'The Choir', logo: 'choir/logo.svg' },
  assetBase: 'library/christmas',
};

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const FALLBACK_SRC = `/api/v1/display/plex:1001?w=${POSTER_FALLBACK_SIZE.w}&h=${POSTER_FALLBACK_SIZE.h}`;

describe('PosterCard', () => {
  it('shows the poster for the item playing', () => {
    const { container } = render(<PosterCard data={DATA} />);
    expect(container.querySelector('img.poster-card__poster').getAttribute('src')).toBe(FALLBACK_SRC);
  });

  it('leaves title, year and performers to the poster and the placard', () => {
    const { queryByText } = render(<PosterCard data={DATA} />);
    expect(queryByText('A Winter Concert')).toBeNull();
    expect(queryByText('2008')).toBeNull();
    expect(queryByText('Guest Singer · Guest Narrator, narrator')).toBeNull();
  });

  it('shows the ensemble\'s logo from the payload\'s asset tree', () => {
    const { container } = render(<PosterCard data={DATA} />);
    const logo = container.querySelector('img.poster-card__logo');
    expect(logo.getAttribute('src')).toMatch(/\/api\/v1\/static\/img\/library\/christmas\/choir\/logo\.svg$/);
    expect(logo.getAttribute('alt')).toBe('The Choir');
  });

  it('has no logo slot when the payload names none', () => {
    const { container } = render(<PosterCard data={{ ...DATA, composer: { name: 'X' } }} />);
    expect(container.querySelector('.poster-card__logo')).toBeNull();
  });

  it('rotates facts on an interval', () => {
    vi.useFakeTimers();
    const { getByText, queryByText } = render(<PosterCard data={DATA} />);
    getByText('First fact.');
    act(() => { vi.advanceTimersByTime(POSTER_FACT_INTERVAL_MS); });
    getByText('Second fact.');
    expect(queryByText('First fact.')).toBeNull();
  });

  it('hides a poster that fails to load and keeps the text', () => {
    const { container, getByText } = render(<PosterCard data={DATA} />);
    fireEvent.error(container.querySelector('img.poster-card__poster'));
    expect(container.querySelector('img.poster-card__poster')).toBeNull();
    getByText('First fact.');
  });

  it('renders nothing without data', () => {
    const { container } = render(<PosterCard data={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('is registered under poster-card, for the right rail', () => {
    expect(SURROUND_BUILTIN_MODULES).toContain('poster-card');
    expect(getSurroundRegistry().has('poster-card')).toBe(true);
    expect(getSurroundRegistry().getMeta('poster-card').regions).toContain('right');
  });
});

describe('PosterCard: a steady rail', () => {
  it('keeps the fact slot even with no fact, so the poster never resizes', () => {
    const { container } = render(<PosterCard data={{ ...DATA, facts: [] }} />);
    expect(container.querySelector('.poster-card__fact-slot')).not.toBeNull();
    expect(container.querySelector('.poster-card__fact')).toBeNull();
  });
});

describe('PosterCard: cheap to draw over a playing video', () => {
  it('asks for the poster at the size the rail draws it, times the pixel ratio', () => {
    // The rail box measures 150x225 CSS px on a 1x screen: the 160 step.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      return this.classList?.contains('poster-card__art')
        ? { width: 150, height: 225, top: 0, left: 0, right: 150, bottom: 225 }
        : { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
    });
    const dpr = window.devicePixelRatio;
    window.devicePixelRatio = 1;
    try {
      const { container } = render(<PosterCard data={DATA} />);
      expect(container.querySelector('img.poster-card__poster').getAttribute('src')).toBe('/api/v1/display/plex:1001?w=160&h=240');
    } finally { window.devicePixelRatio = dpr; }
  });

  it('never asks for the original when the rail has not been laid out', () => {
    const { container } = render(<PosterCard data={DATA} />);
    expect(container.querySelector('img.poster-card__poster').getAttribute('src')).toBe(FALLBACK_SRC);
  });

  it('decodes the poster off the main thread', () => {
    const { container } = render(<PosterCard data={DATA} />);
    expect(container.querySelector('img.poster-card__poster').getAttribute('decoding')).toBe('async');
  });

  it('does not re-render on the clock tick', () => {
    const { rerender } = render(<PosterCard data={DATA} position={1} duration={100} playing seeking={false} />);
    const before = moduleKit.assetUrl.mock.calls.length;
    for (let t = 2; t < 12; t += 1) rerender(<PosterCard data={DATA} position={t} duration={100} playing seeking={false} />);
    expect(moduleKit.assetUrl.mock.calls.length).toBe(before);
    rerender(<PosterCard data={{ ...DATA }} position={12} duration={100} playing seeking={false} />);
    expect(moduleKit.assetUrl.mock.calls.length).toBe(before + 1);
  });
});
