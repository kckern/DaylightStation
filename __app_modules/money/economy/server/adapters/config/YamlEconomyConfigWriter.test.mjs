// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, readTextFromPath, writeFileAtomic, deleteDir, deleteFile, listEntries } from '#system/utils/FileIO.mjs';
import { YamlEconomyConfigWriter } from './YamlEconomyConfigWriter.mjs';

const ORIGINAL = `# Household economy. Edited by hand and by the Admin.
mode: live
ledger: per-user

# the market (spending side)
market:
  mode: dry-run
  quote_ttl_ms: 120000
`;

let dir; let filePath; let historyDir; let t;
beforeEach(() => {
  dir = path.join(os.tmpdir(), `econ-writer-${process.pid}-${Math.random().toString(36).slice(2)}`);
  ensureDir(dir);
  filePath = path.join(dir, 'config.yml');
  historyDir = path.join(dir, 'history');
  writeFileAtomic(filePath, ORIGINAL);
  t = Date.parse('2026-11-29T10:00:00Z');
});
afterEach(() => { deleteDir(dir); });
const writer = () => new YamlEconomyConfigWriter({ filePath, historyDir, clock: () => t });

describe('YamlEconomyConfigWriter', () => {
  it('reads text, a 12-hex revision and the parsed doc', () => {
    const r = writer().read();
    expect(r.text).toBe(ORIGINAL);
    expect(r.revision).toMatch(/^[0-9a-f]{12}$/);
    expect(r.doc.market.mode).toBe('dry-run');
  });
  it('treats an empty file as an empty doc', () => {
    writeFileAtomic(filePath, '');
    expect(writer().read().doc).toEqual({});
  });
  it('treats a missing file as an empty doc and can create the market block', () => {
    deleteFile(filePath);
    const w = writer();
    const r = w.read();
    expect(r.doc).toEqual({});
    w.writeMarket({ market: { mode: 'off' }, baseRevision: r.revision, actor: 'grown-up', summary: 'mode' });
    expect(w.read().doc).toEqual({ market: { mode: 'off' } });
  });
  it('adds a market block to a file that has none, keeping the rest', () => {
    writeFileAtomic(filePath, '# top\nmode: live\n');
    const w = writer();
    w.writeMarket({ market: { mode: 'off' }, baseRevision: w.read().revision, actor: 'grown-up', summary: 'mode' });
    const text = readTextFromPath(filePath);
    expect(text.startsWith('# top\nmode: live\n')).toBe(true);
    expect(w.read().doc).toEqual({ mode: 'live', market: { mode: 'off' } });
    expect(w.readHistory(1)).toEqual({});
  });
  it('invalid YAML is CONFIG_UNREADABLE from read and writeMarket', () => {
    writeFileAtomic(filePath, 'market: [\n');
    const w = writer();
    expect(() => w.read()).toThrow(expect.objectContaining({ code: 'CONFIG_UNREADABLE' }));
    expect(() => w.writeMarket({ market: {}, baseRevision: 'x', actor: 'grown-up', summary: 'x' })).toThrow(expect.objectContaining({ code: 'CONFIG_UNREADABLE' }));
    writeFileAtomic(filePath, '- a list\n');
    expect(() => w.read()).toThrow(expect.objectContaining({ code: 'CONFIG_UNREADABLE' }));
  });
  it('a market anchor aliased elsewhere is CONFIG_UNWRITABLE and nothing is written', () => {
    const text = 'mode: live\nmarket: &m\n  mode: dry-run\nmirror: *m\n';
    writeFileAtomic(filePath, text);
    const w = writer();
    expect(() => w.writeMarket({ market: { mode: 'live' }, baseRevision: w.read().revision, actor: 'grown-up', summary: 'mode' }))
      .toThrow(expect.objectContaining({ code: 'CONFIG_UNWRITABLE' }));
    expect(listEntries(historyDir)).toEqual([]);
    expect(readTextFromPath(filePath)).toBe(text);
  });
  it('keeps the history header parseable when the actor holds a colon', () => {
    const w = writer();
    w.writeMarket({ market: {}, baseRevision: w.read().revision, actor: 'admin:grown-up', summary: 'a: b' });
    expect(w.history()[0]).toMatchObject({ actor: 'admin-grown-up', summary: 'a: b' });
  });
  it('replaces only the market block, keeping comments and other keys, and keeps a history copy', () => {
    const w = writer();
    const { revision } = w.read();
    const out = w.writeMarket({ market: { mode: 'live', quote_ttl_ms: 60000 }, baseRevision: revision, actor: 'grown-up', summary: 'mode, quote_ttl_ms' });
    expect(out.historyNumber).toBe(1);
    const text = readTextFromPath(filePath);
    expect(text.startsWith('# Household economy. Edited by hand and by the Admin.\nmode: live\nledger: per-user\n')).toBe(true);
    expect(text).toContain('# the market (spending side)');
    const after = w.read();
    expect(after.revision).toBe(out.revision);
    expect(after.revision).not.toBe(revision);
    expect(after.doc.market).toEqual({ mode: 'live', quote_ttl_ms: 60000 });
    expect(after.doc.ledger).toBe('per-user');
    const copy = readTextFromPath(path.join(historyDir, '0001.yml'));
    expect(copy).toBe(`# saved 2026-11-29T10:00:00.000Z by grown-up: mode, quote_ttl_ms\n${ORIGINAL}`);
  });
  it('refuses a stale base revision and writes nothing', () => {
    const w = writer();
    const { revision } = w.read();
    writeFileAtomic(filePath, `${ORIGINAL}# hand edit\n`);
    expect(() => w.writeMarket({ market: {}, baseRevision: revision, actor: 'grown-up', summary: 'x' }))
      .toThrow(expect.objectContaining({ code: 'STALE_DRAFT' }));
    expect(w.history()).toEqual([]);
    expect(readTextFromPath(filePath)).toBe(`${ORIGINAL}# hand edit\n`);
  });
  it('lists history newest first and reads an old market back', () => {
    const w = writer();
    w.writeMarket({ market: { mode: 'live' }, baseRevision: w.read().revision, actor: 'grown-up', summary: 'mode' });
    t += 60000;
    w.writeMarket({ market: { mode: 'off' }, baseRevision: w.read().revision, actor: 'kid-one', summary: 'mode again' });
    expect(w.history()).toEqual([
      { n: 2, savedAt: '2026-11-29T10:01:00.000Z', actor: 'kid-one', summary: 'mode again' },
      { n: 1, savedAt: '2026-11-29T10:00:00.000Z', actor: 'grown-up', summary: 'mode' },
    ]);
    expect(w.readHistory(1)).toEqual({ mode: 'dry-run', quote_ttl_ms: 120000 });
    expect(w.readHistory(2)).toEqual({ mode: 'live' });
    expect(() => w.readHistory(9)).toThrow(expect.objectContaining({ code: 'NO_HISTORY' }));
  });
});
