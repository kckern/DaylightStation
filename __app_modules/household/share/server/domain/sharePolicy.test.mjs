import { describe, it, expect } from 'vitest';
import { stripTrackingParams, redactUrls, longTargetIds, TARGET_ID_PHONE_MAX, sharePolicy, sharedUrlIn, shareIntakePaths } from './sharePolicy.mjs';

describe('sharePolicy', () => {
  it('defaults to the living-room TV with no file', () => {
    expect(sharePolicy(null)).toEqual({ defaultTarget: 'livingroom-tv', targets: [{ id: 'livingroom-tv', label: 'Living room TV' }], phoneTarget: 'phone', destinations: [{ id: 'journal', label: 'Journal' }], fallback: 'journal' });
  });
  it('reads targets and a default among them', () => {
    const p = sharePolicy({ default_target: 'office-tv', targets: { 'livingroom-tv': { label: 'Living room' }, 'office-tv': {} } });
    expect(p.defaultTarget).toBe('office-tv');
    expect(p.targets).toEqual([{ id: 'livingroom-tv', label: 'Living room' }, { id: 'office-tv', label: 'office-tv' }]);
  });
  it('falls back to the first target when the default is not one', () => {
    expect(sharePolicy({ default_target: 'nope', targets: { a: {} } }).defaultTarget).toBe('a');
  });
  it('drops bad target ids', () => {
    expect(sharePolicy({ targets: { 'Bad Id': {}, ok: {} } }).targets.map((t) => t.id)).toEqual(['ok']);
  });
});

describe('sharedUrlIn', () => {
  it('finds the URL inside shared text', () => {
    expect(sharedUrlIn('Look at this! https://example.com/v?x=1, so good')).toBe('https://example.com/v?x=1');
  });
  it('null without a URL', () => {
    expect(sharedUrlIn('just words')).toBeNull();
    expect(sharedUrlIn('ftp://x')).toBeNull();
  });
});

describe('shareIntakePaths', () => {
  it('lists /text and one path per target', () => {
    expect(shareIntakePaths(sharePolicy({ targets: { a: {}, b: {} } })))
      .toEqual(['/api/v1/share/text', '/api/v1/share/to/a/text', '/api/v1/share/to/b/text', '/api/v1/share/to/phone/text', '/api/v1/share/to/journal/text']);
  });
});

describe('the phone target', () => {
  it('is never a configured target', () => {
    expect(sharePolicy({ targets: { phone: {}, tv: {} } }).targets.map((t) => t.id)).toEqual(['tv']);
  });
});

describe('redactUrls', () => {
  it('keeps the scheme and host of a URL in a message and drops the rest', () => {
    expect(redactUrls('failed https://youtu.be/dQw4w9WgXcQ?si=abc&list=PLtoken for x'))
      .toBe('failed https://youtu.be/<redacted> for x');
    expect(redactUrls('a http://h.example/p?q=1 b https://g.example')).toBe('a http://h.example/<redacted> b https://g.example/<redacted>');
  });
  it('leaves text with no URL alone, and tolerates non-strings', () => {
    expect(redactUrls('plain message')).toBe('plain message');
    expect(redactUrls(undefined)).toBe('');
  });
});

describe('target ids the phone cannot carry', () => {
  it('names configured ids longer than the phone limit (26), and none otherwise', () => {
    expect(TARGET_ID_PHONE_MAX).toBe(26);
    const long = 'a'.repeat(27);
    expect(longTargetIds({ targets: { [long]: {}, ok: {}, ['b'.repeat(26)]: {} } })).toEqual([long]);
    expect(longTargetIds(null)).toEqual([]);
  });
});

describe('shareTargetsView', () => {
  it('names the device a target is, or null; a throwing lookup is null', async () => {
    const { shareTargetsView } = await import('./sharePolicy.mjs');
    const policy = sharePolicy({ targets: { 'office-tv': { label: 'Office' }, 'den-tv': {} } });
    expect(shareTargetsView(policy, (id) => id === 'office-tv')).toEqual([
      { id: 'office-tv', label: 'Office', device: 'office-tv' },
      { id: 'den-tv', label: 'den-tv', device: null },
    ]);
    expect(shareTargetsView(policy, () => { throw new Error('x'); }).every((t) => t.device === null)).toBe(true);
  });
});

describe('share destinations (non-cast receivers)', () => {
  it('default to the journal, and a configured fallback must be one of them', () => {
    expect(sharePolicy(null)).toMatchObject({ destinations: [{ id: 'journal', label: 'Journal' }], fallback: 'journal' });
    const cfg = { destinations: { journal: { label: 'Diary' }, notebook: {} }, fallback: 'notebook' };
    expect(sharePolicy(cfg)).toMatchObject({ destinations: [{ id: 'journal', label: 'Diary' }, { id: 'notebook', label: 'notebook' }], fallback: 'notebook' });
    expect(sharePolicy({ ...cfg, fallback: 'gone' }).fallback).toBe('journal');
  });
  it('never takes the id of a screen or of the phone, and each has an intake path', () => {
    const p = sharePolicy({ targets: { tv: {} }, destinations: { tv: {}, phone: {}, notes: {} } });
    expect(p.destinations.map((d) => d.id)).toEqual(['notes']);
    expect(shareIntakePaths(p)).toContain('/api/v1/share/to/notes/text');
  });
});

describe('stripTrackingParams', () => {
  it('removes utm_*, si, fbclid, gclid and igshid from every link, nothing else', () => {
    expect(stripTrackingParams('see https://example.com/a?id=7&utm_source=x&utm_medium=y and https://youtu.be/dQw4w9WgXcQ?si=abc&t=42'))
      .toBe('see https://example.com/a?id=7 and https://youtu.be/dQw4w9WgXcQ?t=42');
    expect(stripTrackingParams('https://a.example/p?fbclid=1&gclid=2&igshid=3')).toBe('https://a.example/p');
  });
  it('leaves text and clean links alone, keeps punctuation after a link, and tolerates non-strings', () => {
    expect(stripTrackingParams('just a note')).toBe('just a note');
    expect(stripTrackingParams('https://a.example/p?id=1#frag')).toBe('https://a.example/p?id=1#frag');
    expect(stripTrackingParams('(https://a.example/p?utm_source=x).')).toBe('(https://a.example/p).');
    expect(stripTrackingParams(null)).toBe('');
  });
});
