// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PlayResponseService } from './PlayResponseService.mjs';

/** /play hands metadata through whole; a text item's fields must survive it (spec 4.1, B4). */
describe('PlayResponseService text metadata', () => {
  const svc = new PlayResponseService({ mediaProgressMemory: null, now: () => Date.parse('2026-12-01T12:00:00Z') });
  it('keeps textKind, picture, speaker, conference and reference', () => {
    const talk = svc.toPlayResponse({ id: 'talk:ldsgc/ldsgc202510/12', resumable: true, mediaUrl: '/x.mp4', mediaType: 'video', duration: 780,
      metadata: { textKind: 'talk', picture: true, speaker: 'Elder Gary E. Stevenson', conference: 'October 2025' } });
    expect(talk.metadata).toMatchObject({ textKind: 'talk', picture: true, speaker: 'Elder Gary E. Stevenson', conference: 'October 2025' });
    const chapter = svc.toPlayResponse({ id: 'readalong:scripture/bom/sebom/34541', resumable: true, mediaUrl: '/a', mediaType: 'audio', duration: 600,
      metadata: { textKind: 'scripture', reference: 'Alma 32' } });
    expect(chapter.metadata).toMatchObject({ textKind: 'scripture', reference: 'Alma 32' });
  });
});
