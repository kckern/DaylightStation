import { describe, it, expect } from 'vitest';
import { toQueueItem } from './queue.mjs';

describe('toQueueItem text metadata', () => {
  it('passes textKind, picture, speaker, conference, session and reference', () => {
    const qi = toQueueItem({ id: 'talk:a/b/1', title: 'T', mediaUrl: '/x.mp4', mediaType: 'video',
      metadata: { textKind: 'talk', picture: true, speaker: 'S', office: 'Of the Seventy', conference: 'October 2025', session: 'Saturday Morning', reference: null } });
    expect(qi.metadata).toMatchObject({ textKind: 'talk', picture: true, speaker: 'S', office: 'Of the Seventy', conference: 'October 2025', session: 'Saturday Morning' });
    expect('reference' in qi.metadata).toBe(false);
  });
  it('passes a scripture reference', () => {
    const qi = toQueueItem({ id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32',
      metadata: { textKind: 'scripture', reference: 'Alma 32' } });
    expect(qi.metadata).toMatchObject({ textKind: 'scripture', reference: 'Alma 32' });
    expect('picture' in qi.metadata).toBe(false);
  });
  it('adds nothing to a non-text item', () => {
    const md = toQueueItem({ id: 'plex:1', title: 'x', metadata: { picture: 'yes' } }).metadata;
    for (const k of ['textKind', 'picture', 'speaker', 'office', 'conference', 'session', 'reference']) expect(k in md).toBe(false);
  });
  it('passes no text key for an item that is not a text item, whatever its metadata holds', () => {
    const md = toQueueItem({ id: 'plex:9', title: 'A lecture', metadata: {
      speaker: 'A Lecturer', office: 'Professor', conference: 'Fall 2025', session: 'Morning', reference: 'Ch. 1', picture: true } }).metadata;
    for (const k of ['textKind', 'picture', 'speaker', 'office', 'conference', 'session', 'reference']) expect(k in md).toBe(false);
  });
});
