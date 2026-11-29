// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildDescribeArgs } from "./YtDlpAdapter.mjs";

test('a metadata-only run: no download, no format check, no playlist', () => {
  const argv = buildDescribeArgs('https://example.com/v');
  for (const flag of ['--dump-single-json', '--skip-download', '--no-check-formats', '--no-playlist']) assert.ok(argv.includes(flag), flag);
  assert.ok(!argv.includes('-J') || argv.includes('--dump-single-json'));
});

test('the URL is the last element, after `--`, verbatim and once', () => {
  const url = '--exec=touch /tmp/PWNED';
  const argv = buildDescribeArgs(url);
  assert.equal(argv[argv.length - 1], url);
  assert.equal(argv[argv.length - 2], '--');
  assert.equal(argv.filter((a) => a === url).length, 1);
});
