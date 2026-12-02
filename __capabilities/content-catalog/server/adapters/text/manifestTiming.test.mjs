import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createManifestTiming } from './manifestTiming.mjs';

const contentDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-timing-'));
const write = (dir, rel, text) => {
  const file = path.join(dir, `${rel}.yml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe('createManifestTiming', () => {
  it('reads lead-in and tail (seconds) for the recording', () => {
    const dir = contentDir();
    write(dir, 'readalong/scripture/manifest', 'timing:\n  rex: { leadIn: 3.5, tail: 2 }\n');
    expect(createManifestTiming(dir)('scripture', 'rex')).toEqual({ leadInMs: 3500, tailMs: 2000 });
  });

  it('answers 0 when the manifest, the timing or the kind is missing', () => {
    const dir = contentDir();
    expect(createManifestTiming(dir)('scripture', 'rex')).toEqual({ leadInMs: 0, tailMs: 0 });
    write(dir, 'singalong/hymn/manifest', 'title: Hymns\n');
    expect(createManifestTiming(dir)('hymn', 'default')).toEqual({ leadInMs: 0, tailMs: 0 });
    expect(createManifestTiming(dir)('plex', 'default')).toEqual({ leadInMs: 0, tailMs: 0 });
  });

  it('a manifest that does not parse answers 0 and warns (logger optional)', () => {
    const dir = contentDir();
    write(dir, 'readalong/poetry/manifest', 'timing: [unclosed\n');
    const lines = [];
    const logger = { warn: (event, data) => lines.push({ event, data }) };
    expect(createManifestTiming(dir, { logger })('poem', 'default')).toEqual({ leadInMs: 0, tailMs: 0 });
    expect(lines).toEqual([{ event: 'text.timing.manifest-unreadable', data: { kind: 'poem', error: expect.any(String) } }]);
    expect(createManifestTiming(dir)('poem', 'default')).toEqual({ leadInMs: 0, tailMs: 0 });
  });

  it('falls back to the default recording and ignores bad values', () => {
    const dir = contentDir();
    write(dir, 'readalong/talks/manifest', 'timing:\n  default: { leadIn: 1.25, tail: -4 }\n');
    expect(createManifestTiming(dir)('talk', 'default')).toEqual({ leadInMs: 1250, tailMs: 0 });
    expect(createManifestTiming(dir)('talk', 'other')).toEqual({ leadInMs: 1250, tailMs: 0 });
  });
});
