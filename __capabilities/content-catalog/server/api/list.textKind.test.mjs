import { describe, it, expect } from 'vitest';
import { toListItem } from './list.mjs';

/** A list answer drops metadata (fields are flattened); the text fields stay under metadata (spec 4.1, B4). */
describe('toListItem text metadata', () => {
  it('keeps textKind, picture and the talk fields under metadata', () => {
    const li = toListItem({ id: 'talk:ldsgc/ldsgc202510/12', title: 'T', mediaUrl: '/x.mp4',
      metadata: { textKind: 'talk', picture: true, speaker: 'Elder A', conference: 'October 2025', content: ['long'], parentTitle: 'P' } });
    expect(li.metadata).toEqual({ textKind: 'talk', picture: true, speaker: 'Elder A', conference: 'October 2025' });
    expect(li.parentTitle).toBe('P');
  });
  it('keeps a scripture reference', () => {
    const li = toListItem({ id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', mediaUrl: '/a',
      metadata: { textKind: 'scripture', reference: 'Alma 32' } });
    expect(li.metadata).toEqual({ textKind: 'scripture', reference: 'Alma 32' });
  });
  it('adds no metadata to an item that is not text', () => {
    expect('metadata' in toListItem({ id: 'plex:1', title: 'x', mediaUrl: '/p', metadata: { type: 'movie', speaker: 'x' } })).toBe(false);
  });
});
