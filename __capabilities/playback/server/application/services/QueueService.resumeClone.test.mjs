// A resumed item is the same item with its place: nothing the source set is lost
// (fileVersion, the readalong body, style, subtitle, resume, ...). A rebuild into a bare
// PlayableItem used to drop them.
import { describe, expect, it } from 'vitest';
import { PlayableItem } from '../../../../content-catalog/server/items.mjs';
import { MediaProgress } from '../../../../content-catalog/server/domain/entities/MediaProgress.mjs';
import { QueueService } from './QueueService.mjs';

const LA = 'America/Los_Angeles';

const talk = (extra = {}) => new PlayableItem({
  id: 'talk:ldsgc/ldsgc202510/12', localId: 'ldsgc/ldsgc202510/12', source: 'talk', title: 'A talk',
  mediaType: 'video', mediaUrl: '/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12', duration: 900,
  resumable: true, fileVersion: 'abc:123', content: { type: 'paragraphs', data: ['One.'] }, style: { font: 'serif' },
  resume: false, shuffle: true, thumbnail: '/t.jpg', metadata: { textKind: 'talk', picture: true }, ...extra,
});

const at = (playhead, lastPlayed = '2026-11-26 21:15:00') => new MediaProgress({
  contentId: 'talk:ldsgc/ldsgc202510/12', playhead, duration: 900, playCount: 0, lastPlayed,
});

describe('QueueService._withResumePosition', () => {
  const svc = new QueueService({ mediaProgressMemory: null, timeZone: LA });

  it('keeps everything the source set, with the place and when it was heard', () => {
    const item = talk();
    item.subtitle = 'By Elder X';
    const r = svc._withResumePosition(item, at(404));
    expect(r).toBeInstanceOf(PlayableItem);
    expect(r).not.toBe(item);
    expect(r.resumePosition).toBe(404);
    expect(r.lastPlayedAt).toBe('2026-11-26T21:15:00-08:00');
    expect(r.fileVersion).toBe('abc:123');
    expect(r.content).toEqual({ type: 'paragraphs', data: ['One.'] });
    expect(r.style).toEqual({ font: 'serif' });
    expect(r.subtitle).toBe('By Elder X');
    expect(r.resume).toBe(false);
    expect(r.shuffle).toBe(true);
    expect(r.metadata).toEqual({ textKind: 'talk', picture: true });
    expect(r.watchProgress).toBe(Math.round((404 / 900) * 100));
    expect(r.watchSeconds).toBe(404);
    expect(r.getProgress()).toBe(r.watchProgress);
    expect(item.resumePosition).toBeNull();
    expect('lastPlayedAt' in item).toBe(false);
  });

  it('an explicit watch progress on the source gives way to the new place', () => {
    const r = svc._withResumePosition(talk({ watchProgress: 99 }), at(90));
    expect(r.watchProgress).toBe(10);
  });

  it('the restart path clears the place and its time', () => {
    const resumed = svc._withResumePosition(talk(), at(404));
    const restarted = svc._withResumePosition(resumed, { playhead: null });
    expect(restarted.resumePosition).toBeNull();
    expect('lastPlayedAt' in restarted).toBe(false);
    expect(restarted.fileVersion).toBe('abc:123');
    expect(restarted.watchProgress).toBeNull();
  });

  it('no recorded time: no lastPlayedAt; not resumable: none either', () => {
    expect('lastPlayedAt' in svc._withResumePosition(talk(), at(404, null))).toBe(false);
    expect('lastPlayedAt' in svc._withResumePosition(talk({ resumable: false }), at(404))).toBe(false);
  });
});
