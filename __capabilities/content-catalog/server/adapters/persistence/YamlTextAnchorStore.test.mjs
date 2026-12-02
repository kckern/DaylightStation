import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YamlTextAnchorStore } from './YamlTextAnchorStore.mjs';
import { isTextAnchorStore } from '../../application/ports/ITextAnchorStore.mjs';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'anchors-'));
const store = (dir) => new YamlTextAnchorStore({ resolvePath: rel => path.join(dir, `${rel}.yml`) });
const SCRIPTURE = 'readalong:scripture/bom/sebom/34541';
const fileOf = (dir) => path.join(dir, 'history/text-anchors/readalong/scripture/bom/sebom/34541/rex.yml');

describe('YamlTextAnchorStore', () => {
  it('implements the port', () => {
    expect(isTextAnchorStore(store(root()))).toBe(true);
  });

  it('answers [] for an item with no file', () => {
    expect(store(root()).load('talk:ldsgc/ldsgc202510/12', 'default')).toEqual([]);
  });

  it('saves and loads per item and recording', () => {
    const dir = root(); const s = store(dir);
    s.save(SCRIPTURE, 'rex', [{ block: 4, positionMs: 12000, rev: 'abc' }]);
    expect(s.load(SCRIPTURE, 'rex')).toEqual([{ block: 4, positionMs: 12000, rev: 'abc' }]);
    expect(s.load(SCRIPTURE, 'lds-male')).toEqual([]);
    expect(fs.existsSync(fileOf(dir))).toBe(true);
    const doc = fs.readFileSync(fileOf(dir), 'utf8');
    expect(doc).toMatch(/updatedAt:/);
    expect(fs.readdirSync(path.dirname(fileOf(dir)))).toEqual(['rex.yml']);
  });

  it('refuses ids and recordings that would leave the folder', () => {
    const s = store(root());
    expect(() => s.load('talk:../../etc', 'default')).toThrow(TypeError);
    expect(() => s.load('talk:ldsgc/./x', 'default')).toThrow(TypeError);
    expect(() => s.load('talk:ldsgc/a b', 'default')).toThrow(TypeError);
    expect(() => s.load('nosource', 'default')).toThrow(TypeError);
    expect(() => s.save(SCRIPTURE, '../rex', [])).toThrow(/recording/);
    expect(() => s.load('a/b:c', 'default')).toThrow(/text source/);
    expect(() => s.load('a/b:c', 'default')).not.toThrow(/recording/);
    expect(() => s.load(SCRIPTURE, 'a/b')).toThrow(/recording/);
  });

  it('throws for a damaged file (the caller logs it and treats it as [])', () => {
    const dir = root();
    fs.mkdirSync(path.dirname(fileOf(dir)), { recursive: true });
    fs.writeFileSync(fileOf(dir), 'anchors: [unclosed');
    expect(() => store(dir).load(SCRIPTURE, 'rex')).toThrow();
    fs.writeFileSync(fileOf(dir), '- just a list');
    expect(() => store(dir).load(SCRIPTURE, 'rex')).toThrow(/not a mapping/);
  });

  it('drops malformed entries from a readable file', () => {
    const dir = root();
    fs.mkdirSync(path.dirname(fileOf(dir)), { recursive: true });
    fs.writeFileSync(fileOf(dir), 'anchors:\n  - {block: 2, positionMs: 900, rev: r1}\n  - {block: x, positionMs: 1}\n  - nope\n');
    expect(store(dir).load(SCRIPTURE, 'rex')).toEqual([{ block: 2, positionMs: 900, rev: 'r1' }]);
  });
});
