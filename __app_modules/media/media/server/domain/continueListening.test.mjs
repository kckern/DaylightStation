// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  continueCandidates, continueSettings, isLongFormAudio, collapsesIntoParent, judgeContinueGroup, isLegacyRecord, totalSeconds,
} from './continueListening.mjs';

const NOW = Date.parse('2026-11-26T12:00:00Z');
const rec = (contentId, over = {}) => ({
  contentId, playhead: 600, duration: 3000, lastPlayed: '2026-11-26T10:00:00Z', listenedSec: 600, ...over,
});
const parts = [1, 2, 3, 4, 5].map((n) => ({ id: `plex:10${n}`, title: `Part ${n}`, duration: 3000 }));
const display = { title: 'Part 2', parentTitle: 'Henry VI Part 3', grandparentTitle: 'William Shakespeare', type: 'track', thumbnail: '/t/2' };
const judge = (over) => judgeContinueGroup({
  groupId: 'plex:100', current: rec('plex:102'), display, parts, parent: { title: 'Henry VI Part 3', thumbnail: '/t/book' },
  groupRecords: [rec('plex:101', { playhead: 3000, listenedSec: 2900 }), rec('plex:102')],
  minListenedSec: 300, kind: 'books', ...over,
});

describe('continue listening — the threshold', () => {
  it('defaults to 5 minutes and 90 days', () => {
    expect(continueSettings(undefined)).toEqual({ minListenedMin: 5, unplayedDays: 90 });
    expect(continueSettings({ minListenedMin: 10 }).minListenedMin).toBe(10);
  });

  it('a seek to the middle with under 5 minutes heard never qualifies', () => {
    const out = judgeContinueGroup({
      groupId: 'plex:200', current: rec('plex:200', { playhead: 4000, duration: 10000, listenedSec: 12 }),
      display: { title: 'Snakes', type: 'track' }, groupRecords: [rec('plex:200', { playhead: 4000, duration: 10000, listenedSec: 12 })],
      minListenedSec: 300,
    });
    expect(out).toEqual({ status: 'out', reason: 'not-listened' });
  });

  it('5 minutes heard in total qualifies, summed across the parts', () => {
    const out = judge({ groupRecords: [rec('plex:101', { playhead: 3000, listenedSec: 200 }), rec('plex:102', { listenedSec: 120 })] });
    expect(out.status).toBe('qualified');
    expect(out.row.listenedSec).toBe(320);
  });
});

describe('continue listening — one row per book', () => {
  it('collapses parts into their book, showing the current part', () => {
    const { row } = judge();
    expect(row).toMatchObject({
      contentId: 'plex:100', playContentId: 'plex:102', title: 'Henry VI Part 3', byline: 'William Shakespeare',
      thumbnail: '/t/book', partTitle: 'Part 2', partIndex: 2, partCount: 5, playhead: 600, duration: 3000, legacy: false,
    });
    // 2400 left in part 2 + three more parts of 3000
    expect(row.remainingSec).toBe(2400 + 9000);
  });

  it('a standalone item is its own row', () => {
    const r = rec('plex:300', { duration: 4000 });
    const { row } = judgeContinueGroup({
      groupId: 'plex:300', current: r, display: { title: 'A talk', parentTitle: 'Series', type: 'audiobook' }, groupRecords: [r], minListenedSec: 300,
    });
    expect(row).toMatchObject({ contentId: 'plex:300', playContentId: 'plex:300', title: 'A talk', partTitle: null, partIndex: null, partCount: null, remainingSec: 3400 });
  });
});

describe('continue listening — leaving', () => {
  it('a book with every part finished leaves', () => {
    const done = parts.map((p) => rec(p.id, { playhead: 3000 }));
    expect(judge({ groupRecords: done }).status).toBe('out');
  });

  it('a book marked finished after its last play leaves at once', () => {
    const marked = rec('plex:100', { playhead: 9000, duration: 9000, completedAt: '2026-11-26T11:00:00Z', lastPlayed: null });
    expect(judge({ groupRecords: [rec('plex:102'), marked] })).toEqual({ status: 'out', reason: 'finished' });
  });

  it('a book removed from Continue leaves; played again after, it comes back', () => {
    expect(judge({ removed: { 'plex:100': { removedAt: '2026-11-26T11:00:00Z' } } }).status).toBe('out');
    expect(judge({ removed: { 'plex:100': { removedAt: '2026-11-26T09:00:00Z' } } }).status).toBe('qualified');
  });

  it('candidates leave out finished, removed and 90-day-old items', () => {
    const records = [
      rec('plex:1'),
      rec('plex:2', { playhead: 3000 }),
      rec('plex:3', { lastPlayed: '2026-08-01T10:00:00Z' }),
      rec('plex:4'),
      rec('plex:5', { playhead: 0 }),
    ];
    const ids = continueCandidates(records, { removed: { 'plex:4': { removedAt: '2026-11-26T11:00:00Z' } }, nowEpoch: NOW }).map((r) => r.contentId);
    expect(ids).toEqual(['plex:1']);
  });
});

describe('continue listening — legacy entries', () => {
  const legacy = (over) => rec('plex:102', { listenedSec: undefined, ...over });

  it('progress with no listened time is legacy; a measured record is not', () => {
    expect(isLegacyRecord(legacy())).toBe(true);
    expect(isLegacyRecord(rec('plex:1'))).toBe(false);
    expect(isLegacyRecord(rec('plex:1', { listenedSec: 30, listenLegacy: true }))).toBe(true);
  });

  it('undecided, a legacy book stays in the answer flagged legacy', () => {
    const out = judge({ current: legacy(), groupRecords: [legacy()] });
    expect(out.status).toBe('legacy');
    expect(out.row.legacy).toBe(true);
  });

  it('Keep makes it a normal entry; Clear takes it out', () => {
    expect(judge({ current: legacy(), groupRecords: [legacy()], decisions: { 'plex:100': { decision: 'keep' } } }).status).toBe('qualified');
    expect(judge({ current: legacy(), groupRecords: [legacy()], decisions: { 'plex:100': { decision: 'clear' } } }))
      .toEqual({ status: 'out', reason: 'cleared' });
  });

  it('a cleared book heard for 5 minutes again comes back on its own', () => {
    const heard = legacy({ listenedSec: 400, listenLegacy: true });
    expect(judge({ current: heard, groupRecords: [heard], decisions: { 'plex:100': { decision: 'clear' } } }).status).toBe('qualified');
  });
});

describe('continue listening — what is long audio', () => {
  it('books and talks always; music never; unknown audio by length', () => {
    expect(isLongFormAudio({ type: 'track', duration: 60 }, 'books')).toBe(true);
    expect(isLongFormAudio({ type: 'track', duration: 3600 }, 'music')).toBe(false);
    expect(isLongFormAudio({ type: 'track', duration: 3600 }, null)).toBe(true);
    expect(isLongFormAudio({ type: 'track', duration: 300 }, null)).toBe(false);
    expect(isLongFormAudio({ type: 'episode', duration: 3600 }, null)).toBe(false);
  });
});

describe('continue listening — too short to continue', () => {
  const standalone = (contentId, duration, over = {}) => judgeContinueGroup({
    groupId: contentId, current: rec(contentId, { duration, playhead: Math.min(17, duration), listenedSec: 600 }),
    display: { title: 'Item', type: 'track' }, groupRecords: [rec(contentId, { duration, listenedSec: 600 })],
    minListenedSec: 300, kind: 'books', ...over,
  });

  it('a 79-second item or an 11-minute clip in a books library is not Continue listening', () => {
    expect(standalone('plex:441034', 79)).toEqual({ status: 'out', reason: 'short' });
    expect(standalone('plex:622178', 691)).toEqual({ status: 'out', reason: 'short' });
  });

  it('a single-file book of 20 minutes or more stays', () => {
    expect(standalone('plex:727000', 1200).status).toBe('qualified');
    expect(standalone('plex:727001', 17687).status).toBe('qualified');
  });

  it('an item with no known length is kept, not marked short (legacy records lack a duration)', () => {
    expect(standalone('plex:727002', 0).status).not.toBe('out');
    const bare = rec('plex:727003');
    delete bare.duration;
    const out = judgeContinueGroup({
      groupId: 'plex:727003', current: bare, display: { title: 'Item', type: 'track' }, groupRecords: [bare],
      minListenedSec: 300, kind: 'books',
    });
    expect(out.status).not.toBe('out');
    expect(totalSeconds({ standalone: true, current: bare, display: {} })).toBeNull();
    expect(totalSeconds({ standalone: true, current: rec('plex:1', { duration: 0 }), display: { duration: 900 } })).toBe(900);
  });

  it('a book counts its parts in all, short parts or not; unknown parts never drop it', () => {
    const short = [1, 2].map((n) => ({ id: `plex:10${n}`, duration: 300 }));
    expect(judge({ parts: short, current: rec('plex:102'), groupRecords: [rec('plex:102')] }))
      .toEqual({ status: 'out', reason: 'short' });
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `plex:1${i}`, duration: 300 }));
    expect(judge({ parts: many, current: rec('plex:11'), groupRecords: [rec('plex:11')] }).status).toBe('qualified');
    expect(totalSeconds({ standalone: false, current: rec('plex:1', { duration: 60 }), parts: null })).toBeNull();
  });
});

describe('continue listening — text collections (spec 8.4, B9)', () => {
  it('a scripture chapter, a talk and a poem are long-form whatever their length; a hymn never', () => {
    expect(isLongFormAudio({ type: 'chapter', duration: 63, textKind: 'poem' }, null)).toBe(true);
    expect(isLongFormAudio({ type: 'talk', duration: 600, textKind: 'talk' }, null)).toBe(true);
    expect(isLongFormAudio({ type: 'readalong', duration: 300, textKind: 'scripture' }, null)).toBe(true);
    expect(isLongFormAudio({ type: 'track', duration: 3000, textKind: 'hymn' }, null)).toBe(false);
    // Without a text kind nothing changed: a talk video and a 63 s poem were never long audio.
    expect(isLongFormAudio({ type: 'talk', duration: 600 }, null)).toBe(false);
    expect(isLongFormAudio({ type: 'chapter', duration: 63 }, null)).toBe(false);
  });

  it('text items collapse into their collection; hymns do not', () => {
    expect(collapsesIntoParent(null, 'scripture')).toBe(true);
    expect(collapsesIntoParent(null, 'talk')).toBe(true);
    expect(collapsesIntoParent(null, 'poem')).toBe(true);
    expect(collapsesIntoParent(null, 'hymn')).toBe(false);
    expect(collapsesIntoParent('books')).toBe(true);
    expect(collapsesIntoParent(null)).toBe(false);
  });

  const poems = [1, 2, 3].map((n) => ({ id: `readalong:poetry/remedy/0${n}`, title: `Poem ${n}`, duration: 60 }));
  const poemRec = (id, over = {}) => rec(id, { playhead: 30, duration: 60, listenedSec: 60, ...over });

  it('keeps a 3-minute poem collection with 2 minutes heard (no 20-minute drop for a text collection)', () => {
    const out = judgeContinueGroup({
      groupId: 'text:poem/remedy', current: poemRec('readalong:poetry/remedy/02'),
      display: { title: 'Poem 2', type: 'poem' }, parent: { title: 'Remedy', type: 'series' }, parts: poems,
      groupRecords: [poemRec('readalong:poetry/remedy/01', { playhead: 60 }), poemRec('readalong:poetry/remedy/02')],
      minListenedSec: 60, textKind: 'poem',
    });
    expect(out.status).toBe('qualified');
    expect(out.row).toMatchObject({ contentId: 'text:poem/remedy', title: 'Remedy', partTitle: 'Poem 2', partIndex: 2, partCount: 3, textKind: 'poem' });
  });

  it('the listened threshold still applies to a text collection', () => {
    const out = judgeContinueGroup({
      groupId: 'text:poem/remedy', current: poemRec('readalong:poetry/remedy/02', { listenedSec: 20 }),
      display: { title: 'Poem 2' }, parts: poems, groupRecords: [poemRec('readalong:poetry/remedy/02', { listenedSec: 20 })],
      minListenedSec: 300, textKind: 'poem',
    });
    expect(out).toEqual({ status: 'out', reason: 'not-listened' });
  });

  it('matches parts by key, so a chapter heard in another version is found and counted once', () => {
    const chapters = [1, 2, 3].map((n) => ({ id: `readalong:scripture/bom/sebom/${n}`, title: `Alma ${n}`, duration: 600 }));
    const keyOf = (id) => `scripture:${String(id).split('/').pop()}`;
    const current = rec('readalong:scripture/bom/rex/2', { playhead: 200, duration: 0, listenedSec: 200 });
    const out = judgeContinueGroup({
      groupId: 'text:scripture/bom/alma', current, display: { title: 'Alma 2' }, parent: { title: 'Alma', type: 'book' },
      parts: chapters, keyOf, textKind: 'scripture', minListenedSec: 300,
      groupRecords: [
        rec('readalong:scripture/bom/sebom/1', { playhead: 600, listenedSec: 500 }),
        rec('readalong:scripture/bom/rex/1', { playhead: 600, listenedSec: 550 }),
        current,
      ],
    });
    expect(out.status).toBe('qualified');
    // chapter 1 heard twice counts its higher measure once: 550 + 200
    expect(out.row).toMatchObject({ partIndex: 2, partCount: 3, playContentId: 'readalong:scripture/bom/rex/2', listenedSec: 750, duration: 600 });
    // 400 left in chapter 2 (its length from the part) + chapter 3
    expect(out.row.remainingSec).toBe(400 + 600);
  });

  it('a text collection is finished when every part is finished in some version', () => {
    const chapters = [1, 2].map((n) => ({ id: `readalong:scripture/bom/sebom/${n}`, duration: 600 }));
    const keyOf = (id) => `scripture:${String(id).split('/').pop()}`;
    const done = (id) => rec(id, { playhead: 600, duration: 600, percent: 100, completedAt: '2026-11-26T10:00:00Z' });
    const out = judgeContinueGroup({
      groupId: 'text:scripture/bom/x', current: rec('readalong:scripture/bom/rex/2'), parts: chapters, keyOf, textKind: 'scripture',
      groupRecords: [done('readalong:scripture/bom/rex/1'), done('readalong:scripture/bom/sebom/2'), rec('readalong:scripture/bom/rex/2')],
      minListenedSec: 0,
    });
    expect(out).toEqual({ status: 'out', reason: 'finished' });
  });
});

describe('continue listening — text collections are never legacy', () => {
  const poems = [1, 2].map((n) => ({ id: `readalong:poetry/remedy/0${n}`, duration: 60 }));
  it('a text record without listened time is left out, not flagged legacy', () => {
    const r = rec('readalong:poetry/remedy/02', { playhead: 30, duration: 60, listenedSec: undefined });
    const out = judgeContinueGroup({
      groupId: 'text:poem/remedy', current: r, parts: poems, groupRecords: [r], minListenedSec: 60, textKind: 'poem', keyOf: (id) => id,
    });
    expect(out).toEqual({ status: 'out', reason: 'not-listened' });
  });

  it('a keep decision does not admit a text collection below the threshold', () => {
    const r = rec('readalong:poetry/remedy/02', { playhead: 30, duration: 60, listenedSec: 10 });
    const out = judgeContinueGroup({
      groupId: 'text:poem/remedy', current: r, parts: poems, groupRecords: [r], minListenedSec: 60, textKind: 'poem', keyOf: (id) => id,
      decisions: { 'text:poem/remedy': { decision: 'keep' } },
    });
    expect(out.status).toBe('out');
  });

  it('unmeasured records beside measured ones do not make the row legacy', () => {
    const old = rec('readalong:poetry/remedy/01', { playhead: 60, duration: 60, listenedSec: undefined });
    const r = rec('readalong:poetry/remedy/02', { playhead: 30, duration: 60, listenedSec: 90 });
    const out = judgeContinueGroup({
      groupId: 'text:poem/remedy', current: r, parts: poems, groupRecords: [old, r], minListenedSec: 60, textKind: 'poem', keyOf: (id) => id,
    });
    expect(out.status).toBe('qualified');
    expect(out.row.legacy).toBe(false);
  });
});

describe('the kind of the newest play (one answer for phone and web)', () => {
  it('an app or test play takes the book out; ambient, scheduled, occasion, media and unknown keep it', () => {
    expect(judge({ playKind: 'app' })).toEqual({ status: 'out', reason: 'kind:app' });
    expect(judge({ playKind: 'not-household' })).toEqual({ status: 'out', reason: 'kind:not-household' });
    // A routine-started bedtime story is still a book someone is in; a talk played
    // from a household list (an occasion) stays too.
    for (const playKind of ['ambient', 'scheduled', 'occasion', 'media', null, undefined]) {
      expect(judge({ playKind }).status).toBe('qualified');
    }
  });
});
