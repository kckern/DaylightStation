import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { migrateTalkProgress, main } from './talk-progress-ids.cli.mjs';

const SAMPLE = {
  'talk:ldsgc202510/26': { playhead: 87, duration: 669, percent: 13, playCount: 2, lastPlayed: '2026-02-01 15:11:04', watchTime: 0 },
  'talk:ldsgc202510/13': { playhead: 21, percent: 3, playCount: 1, lastPlayed: '2026-01-04 20:51:28', watchTime: 5 },
  'talk:ldsgc/ldsgc202510/13': { playhead: 300, duration: 800, percent: 2, playCount: 1, lastPlayed: '2026-11-01 14:26:47', watchTime: 10 },
  'talk:ldsgc202510/14': { playhead: 10, percent: 40, playCount: 3, lastPlayed: '2026-12-01 09:00:00' },
  'talk:ldsgc/ldsgc202510/14': { playhead: 50, percent: 7, playCount: 1, lastPlayed: '2026-11-01 14:32:02' },
  'talk:ldsgc202510': { playhead: 0, playCount: 1, lastPlayed: '2026-02-10 09:17:16' },
  'talk:ldsgc/15': { playhead: 5, percent: 1, playCount: 1, lastPlayed: '2025-07-30 09:17:14' },
  'talk:ldsgc': { playhead: 0, playCount: 1, lastPlayed: '2025-07-01 09:00:00' },
};

describe('migrateTalkProgress', () => {
  it('renames a conference/number key to the long form', () => {
    const { data, changes } = migrateTalkProgress(SAMPLE);
    expect(data['talk:ldsgc/ldsgc202510/26']).toEqual(SAMPLE['talk:ldsgc202510/26']);
    expect(data['talk:ldsgc202510/26']).toBeUndefined();
    expect(changes).toContainEqual({ kind: 'rename', from: 'talk:ldsgc202510/26', to: 'talk:ldsgc/ldsgc202510/26' });
  });

  it('renames the conference container key', () => {
    const { data } = migrateTalkProgress(SAMPLE);
    expect(data['talk:ldsgc/ldsgc202510']).toEqual(SAMPLE['talk:ldsgc202510']);
    expect(data['talk:ldsgc202510']).toBeUndefined();
  });

  it('merges a collision: newer playhead and lastPlayed, larger percent, summed counts', () => {
    const { data, changes } = migrateTalkProgress(SAMPLE);
    // long form is newer
    expect(data['talk:ldsgc/ldsgc202510/13']).toEqual({
      playhead: 300, duration: 800, percent: 3, playCount: 2, lastPlayed: '2026-11-01 14:26:47', watchTime: 15,
    });
    // short form is newer
    expect(data['talk:ldsgc/ldsgc202510/14']).toEqual({
      playhead: 10, percent: 40, playCount: 4, lastPlayed: '2026-12-01 09:00:00', watchTime: 0,
    });
    expect(changes).toContainEqual({ kind: 'merge', from: 'talk:ldsgc202510/13', to: 'talk:ldsgc/ldsgc202510/13' });
  });

  it('merges spots per device, the newer spot winning on each device', () => {
    const tv1 = { playhead: 1, lastPlayed: '2026-01-01 10:00:00' };
    const tv2 = { playhead: 2, lastPlayed: '2026-11-01 10:00:00' };
    const phoneOld = { playhead: 3, lastPlayed: '2026-01-02 10:00:00' };
    const phoneNew = { playhead: 4, lastPlayed: '2026-12-02 10:00:00' };
    const office = { playhead: 5, lastPlayed: '2025-12-01 10:00:00' };
    const { data } = migrateTalkProgress({
      'talk:ldsgc202510/12': { playhead: 1, lastPlayed: '2026-01-02 10:00:00', spots: { tv: tv1, phone: phoneNew, office } },
      'talk:ldsgc/ldsgc202510/12': { playhead: 2, lastPlayed: '2026-11-01 10:00:00', spots: { tv: tv2, phone: phoneOld } },
    });
    expect(data['talk:ldsgc/ldsgc202510/12'].spots).toEqual({ tv: tv2, phone: phoneNew, office });
    expect(data['talk:ldsgc/ldsgc202510/12'].playhead).toBe(2);
  });

  it('leaves series-less and already-long keys untouched', () => {
    const { data, changes } = migrateTalkProgress(SAMPLE);
    expect(data['talk:ldsgc/15']).toEqual(SAMPLE['talk:ldsgc/15']);
    expect(data['talk:ldsgc']).toEqual(SAMPLE['talk:ldsgc']);
    expect(changes.some(c => c.from === 'talk:ldsgc/15' || c.from === 'talk:ldsgc')).toBe(false);
    expect(Object.keys(data)).toHaveLength(6);
  });

  it('is idempotent and does not change its input', () => {
    const before = JSON.stringify(SAMPLE);
    const once = migrateTalkProgress(SAMPLE).data;
    expect(JSON.stringify(SAMPLE)).toBe(before);
    expect(migrateTalkProgress(once)).toEqual({ data: once, changes: [] });
  });
});

describe('talk-progress-ids CLI', () => {
  let dir;
  let file;
  const out = [];
  const io = { write: (s) => out.push(s), now: () => new Date('2026-12-01T12:00:00Z') };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-progress-'));
    file = path.join(dir, 'talk.yml');
    fs.writeFileSync(file, yaml.dump(SAMPLE));
    out.length = 0;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('dry run is the default: prints the changes and writes nothing', async () => {
    const raw = fs.readFileSync(file, 'utf8');
    const summary = await main(['--file', file], io);
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    expect(fs.existsSync(path.join(dir, '_backups'))).toBe(false);
    expect(summary).toMatchObject({ mode: 'dry-run', renamed: 2, merged: 2, keysBefore: 8, keysAfter: 6 });
    expect(out.join('')).toContain('talk:ldsgc202510/26 -> talk:ldsgc/ldsgc202510/26');
  });

  it('--apply keeps a backup first and writes the migrated file', async () => {
    const raw = fs.readFileSync(file, 'utf8');
    const summary = await main(['--file', file, '--apply'], io);
    const backup = path.join(dir, '_backups', 'talk.yml.bak-2026-12-01-talk-id-migration');
    expect(summary).toMatchObject({ mode: 'apply', backup });
    expect(fs.readFileSync(backup, 'utf8')).toBe(raw);
    const written = yaml.load(fs.readFileSync(file, 'utf8'));
    expect(written).toEqual(migrateTalkProgress(SAMPLE).data);
    expect(fs.readdirSync(dir).sort()).toEqual(['_backups', 'talk.yml']);
  });

  it('--apply never overwrites an earlier backup', async () => {
    await main(['--file', file, '--apply'], io);
    const migrated = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, yaml.dump(SAMPLE));
    await expect(main(['--file', file, '--apply'], io)).rejects.toThrow(/EEXIST/);
    // the file is left as it was when the backup could not be kept
    expect(fs.readFileSync(file, 'utf8')).toBe(yaml.dump(SAMPLE));
    expect(migrated).not.toBe(yaml.dump(SAMPLE));
  });

  it('--apply with nothing to change writes nothing', async () => {
    fs.writeFileSync(file, yaml.dump({ 'talk:ldsgc/15': SAMPLE['talk:ldsgc/15'] }));
    const summary = await main(['--file', file, '--apply'], io);
    expect(summary).toMatchObject({ mode: 'apply', renamed: 0, merged: 0, backup: null });
    expect(fs.existsSync(path.join(dir, '_backups'))).toBe(false);
  });
});
