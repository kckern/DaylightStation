import { describe, it, expect } from 'vitest';
import { isSharedMediaSource, isDirectSource } from './ISharedMediaSource.mjs';

const recognize = () => null;

describe('isSharedMediaSource', () => {
  it('takes a fetched source (recognize + fetch)', () => {
    expect(isSharedMediaSource({ recognize, fetch: async () => {} })).toBe(true);
  });
  it('takes a direct source (recognize + resolve)', () => {
    expect(isSharedMediaSource({ recognize, resolve: async () => {} })).toBe(true);
  });
  it('refuses a source that can neither fetch nor resolve', () => {
    expect(isSharedMediaSource({ recognize })).toBe(false);
    expect(isSharedMediaSource(null)).toBe(false);
    expect(isSharedMediaSource({ fetch: async () => {} })).toBe(false);
  });
});

describe('isDirectSource', () => {
  it('is true only for a source that resolves and does not fetch', () => {
    expect(isDirectSource({ recognize, resolve: async () => {} })).toBe(true);
    expect(isDirectSource({ recognize, fetch: async () => {} })).toBe(false);
    expect(isDirectSource({ recognize, fetch: async () => {}, resolve: async () => {} })).toBe(false);
    expect(isDirectSource(null)).toBe(false);
    expect(isDirectSource(undefined)).toBe(false);
  });
});

describe('a subclass of the port', () => {
  it('that only resolves is direct (the base class defines no fetch)', async () => {
    const { ISharedMediaSource } = await import('./ISharedMediaSource.mjs');
    class Direct extends ISharedMediaSource { recognize() { return null; } async resolve() { return { declined: 'unavailable' }; } }
    class Fetched extends ISharedMediaSource { recognize() { return null; } async fetch() { return { kind: 'failed', error: 'x' }; } }
    expect(isSharedMediaSource(new Direct())).toBe(true);
    expect(isDirectSource(new Direct())).toBe(true);
    expect(isDirectSource(new Fetched())).toBe(false);
  });
});
