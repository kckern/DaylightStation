import { describe, it, expect } from 'vitest';
import { linkCandidate, previewCard, linkDestinations, primaryDestination, formatLength } from './linkCandidate.js';

describe('linkCandidate: what the search box asks the server about', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'www.youtube.com'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share', 'm.youtube.com'],
    ['https://youtu.be/dQw4w9WgXcQ?si=AbCdEf123', 'youtu.be'],
    ['https://youtu.be/dQw4w9WgXcQ?t=42', 'youtu.be'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'www.youtube.com'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ?si=x', 'www.youtube.com'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'www.youtube.com'],
    ['http://youtube.com/watch?v=dQw4w9WgXcQ&list=PLsecret&index=3', 'youtube.com'],
  ])('a link (%s) is asked about as given, logged by host only', (text, host) => {
    const found = linkCandidate(text);
    expect(found.url).toBe(new URL(text).toString());
    expect(found.logFields).toEqual({ host });
    expect(JSON.stringify(found.logFields)).not.toMatch(/dQw4w9WgXcQ|si=|list=/);
  });

  it('finds a link inside surrounding words (a title around it), trailing punctuation dropped', () => {
    expect(linkCandidate('Watch this! https://youtu.be/dQw4w9WgXcQ?t=10).').url).toBe('https://youtu.be/dQw4w9WgXcQ?t=10');
  });

  it('a bare 11-character id is asked as a youtu.be link, logged by its id', () => {
    expect(linkCandidate('  dQw4w9WgXcQ ')).toEqual({ url: 'https://youtu.be/dQw4w9WgXcQ', logFields: { videoId: 'dQw4w9WgXcQ' } });
  });

  it('an 11-letter word is only a candidate: the server decides (and its "no preview" shows nothing)', () => {
    expect(linkCandidate('programmers')?.url).toBe('https://youtu.be/programmers');
    expect(previewCard({ kind: 'video', provider: 'youtube', title: null, channel: null, durationSec: null, thumbnail: 'https://i.ytimg.com/vi/programmers/hqdefault.jpg' })).toBeNull();
    expect(previewCard(null)).toBeNull(); // 404 no_handler
  });

  it('ordinary words, two tokens and wrong lengths are not candidates', () => {
    for (const text of ['', 'bluey', 'the office', 'dQw4w9WgXcQ extra', 'dQw4w9WgXc', 'dQw4w9WgXcQQ', 'ftp://x.example/y']) {
      expect(linkCandidate(text)).toBeNull();
    }
  });
});

describe('previewCard', () => {
  it('keeps what the preview says; a non-https thumbnail is dropped', () => {
    expect(previewCard({ kind: 'video', provider: 'youtube', title: ' Me at the zoo ', channel: 'jawed', durationSec: 19, thumbnail: 'http://x/y.jpg' }))
      .toEqual({ mediaKind: 'video', provider: 'youtube', title: 'Me at the zoo', channel: 'jawed', durationSec: 19, thumbnail: null });
  });
  it('a channel alone is still a card, titled by kind', () => {
    expect(previewCard({ kind: 'video', title: null, channel: 'jawed', durationSec: null }).title).toBe('Video');
    expect(previewCard({ kind: 'audio', title: null, channel: 'J. R. R. Tolkien', durationSec: null }).title).toBe('Audio');
  });
  it('an audio link (a Libby book) is a card; one the server declines (castable: false) is not', () => {
    const book = { kind: 'audio', provider: 'libby', title: 'The Hobbit', channel: 'J. R. R. Tolkien', durationSec: null, thumbnail: 'https://img1.od-cdn.com/510.jpg' };
    expect(previewCard(book)).toEqual({ mediaKind: 'audio', provider: 'libby', title: 'The Hobbit', channel: 'J. R. R. Tolkien', durationSec: null, thumbnail: 'https://img1.od-cdn.com/510.jpg' });
    expect(previewCard({ kind: 'audio', provider: 'libby', castable: false, reason: 'not-loaned', title: 'The Hobbit' })).toBeNull();
    expect(previewCard({ kind: 'text', title: 'A page' })).toBeNull();
  });
  it('formats the length', () => {
    expect([formatLength(19), formatLength(245), formatLength(3723), formatLength(null)]).toEqual(['0:19', '4:05', '1:02:03', null]);
  });
});

describe('linkDestinations: Media screens to share targets', () => {
  const devices = [{ id: 'livingroom-tv', name: 'Living Room TV' }, { id: 'office-tv', name: 'Office' }, { id: 'garage-tv' }, { id: 'phone', type: 'phone' }];
  const targets = {
    defaultTarget: 'livingroom-tv',
    targets: [
      { id: 'livingroom-tv', label: 'Living room TV', device: 'livingroom-tv' },
      { id: 'office-tv', label: 'Office', device: 'office-tv' },
      { id: 'den-tv', label: 'Den', device: null }, // no such household device
      { id: 'attic-tv', label: 'Attic', device: 'attic-tv' }, // a device Media does not list
    ],
    phone: true,
  };
  const nameOf = (d) => d.name ?? d.id;

  it('offers only screens a share target names, by the server\'s device id; never the phone', () => {
    expect(linkDestinations(targets, devices, nameOf)).toEqual([
      { target: 'livingroom-tv', deviceId: 'livingroom-tv', name: 'Living Room TV', isDefault: true },
      { target: 'office-tv', deviceId: 'office-tv', name: 'Office', isDefault: false },
    ]);
  });

  it('an older server (targets without device) offers nothing rather than guess', () => {
    expect(linkDestinations({ targets: [{ id: 'office-tv', label: 'Office' }] }, devices, nameOf)).toEqual([]);
    expect(linkDestinations(null, devices, nameOf)).toEqual([]);
  });

  it('the ▶ names the aimed or learned screen when a share reaches it, else the default', () => {
    const dests = linkDestinations(targets, devices, nameOf);
    expect(primaryDestination(dests, ['office-tv']).target).toBe('office-tv');
    expect(primaryDestination(dests, ['garage-tv']).target).toBe('livingroom-tv');
    expect(primaryDestination(dests, []).target).toBe('livingroom-tv');
    expect(primaryDestination([], ['office-tv'])).toBeNull();
  });
});
