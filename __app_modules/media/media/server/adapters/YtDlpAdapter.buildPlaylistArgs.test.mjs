// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildPlaylistArgs } from "./YtDlpAdapter.mjs";

test('a flat read, capped, with the URL last after `--`', () => {
  const url = 'https://www.youtube.com/playlist?list=PLabcdefghijk';
  const argv = buildPlaylistArgs(url, 50);
  for (const flag of ['--flat-playlist', '-J', '--no-warnings']) assert.ok(argv.includes(flag), flag);
  assert.equal(argv[argv.indexOf('--playlist-end') + 1], '50');
  assert.equal(argv[argv.length - 1], url);
  assert.equal(argv[argv.length - 2], '--');
});

test('the cap is clamped and a hostile URL stays one positional', () => {
  assert.equal(buildPlaylistArgs('https://x', 5000)[buildPlaylistArgs('https://x', 5000).indexOf('--playlist-end') + 1], '200');
  assert.equal(buildPlaylistArgs('https://x', 'junk')[buildPlaylistArgs('https://x', 'junk').indexOf('--playlist-end') + 1], '50');
  const bad = '--exec=touch /tmp/x';
  const argv = buildPlaylistArgs(bad);
  assert.equal(argv.filter((a) => a === bad).length, 1);
  assert.equal(argv[argv.length - 1], bad);
});
