// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePlaylistInfo } from "./YtDlpAdapter.mjs";

// Trimmed from a real `yt-dlp --flat-playlist -J` of a public playlist, run with the argv buildPlaylistArgs builds.
const real = JSON.parse(readFileSync(new URL('./__fixtures__/yt-dlp-flat-playlist.json', import.meta.url), 'utf8'));

test('real output: title, channel, the playlist\'s real size, and every entry with its length', () => {
  const out = parsePlaylistInfo(real);
  assert.equal(out.title, 'Classical Piano Music');
  assert.equal(out.channel, 'Essential Classic');
  assert.equal(out.count, 68);
  assert.equal(out.items.length, 6);
  assert.deepEqual(out.items[0], { id: 'e955aUTel8U', title: 'Classical Piano - The Essential Masterpieces', duration: 7934 });
  assert.ok(out.items.every((i) => /^[A-Za-z0-9_-]{11}$/.test(i.id) && i.duration > 0));
});

test('a private or deleted entry is dropped, a missing length stays null (as yt-dlp prints them)', () => {
  const out = parsePlaylistInfo({
    title: 'L', uploader: 'U', playlist_count: 5,
    entries: [
      { id: 'aaaaaaaaaaa', title: 'Fine', duration: 61 },
      { id: 'bbbbbbbbbbb', title: '[Private video]', duration: null },
      { id: 'ccccccccccc', title: '[Deleted video]', duration: null },
      { id: 'ddddddddddd', title: 'A live one', duration: null, live_status: 'is_upcoming' },
      { id: 'eeeeeeeeeee', title: 'Hidden', duration: 10, availability: 'private' },
      null, { title: 'no id' },
    ],
  });
  assert.deepEqual(out.items.map((i) => [i.id, i.duration]), [['aaaaaaaaaaa', 61], ['ddddddddddd', null]]);
  assert.equal(out.channel, 'U');
  assert.equal(out.count, 5);
});

test('nothing usable is an empty list, never a throw', () => {
  assert.deepEqual(parsePlaylistInfo(null), { title: null, channel: null, count: 0, items: [] });
  assert.deepEqual(parsePlaylistInfo({ entries: 'x' }).items, []);
});
