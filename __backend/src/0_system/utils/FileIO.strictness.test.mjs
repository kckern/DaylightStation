import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveYamlPath, loadYaml, loadYamlSafe, yamlExists, saveYaml, saveYamlToPath, writeFile,
} from './FileIO.mjs';

const canTestPermissions = process.getuid?.() !== 0;

describe('FileIO strictness: unreadable is not absent', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fileio-strict-')); });
  afterEach(() => {
    try { fs.chmodSync(path.join(dir, 'locked'), 0o755); } catch { /* may not exist */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('missing file resolves to null and loads as null', () => {
    const base = path.join(dir, 'nothing');
    expect(resolveYamlPath(base)).toBeNull();
    expect(loadYaml(base)).toBeNull();
    expect(loadYamlSafe(base)).toBeNull();
    expect(yamlExists(base)).toBe(false);
  });

  it('missing parent directory (ENOTDIR path) is also absent', () => {
    fs.writeFileSync(path.join(dir, 'plain'), 'x');
    expect(resolveYamlPath(path.join(dir, 'plain', 'child'))).toBeNull();
  });

  it('loadYamlSafe forgives malformed YAML but loadYaml does not', () => {
    fs.writeFileSync(path.join(dir, 'bad.yml'), 'a: [unclosed\n');
    expect(loadYamlSafe(path.join(dir, 'bad'))).toBeNull();
    expect(() => loadYaml(path.join(dir, 'bad'))).toThrow();
  });

  it.runIf(canTestPermissions)('an unreadable directory throws instead of reading as missing', () => {
    const locked = path.join(dir, 'locked');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'ledger.yml'), 'a: 1\n');
    fs.chmodSync(locked, 0o000);
    const base = path.join(locked, 'ledger');
    expect(() => resolveYamlPath(base)).toThrow(/EACCES/);
    expect(() => loadYaml(base)).toThrow(/EACCES/);
    expect(() => loadYamlSafe(base)).toThrow(/EACCES/);
    expect(yamlExists(base)).toBe(false);
  });
});

describe('FileIO writers are atomic by default', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fileio-atomic-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const stagingLeftovers = () => fs.readdirSync(dir).filter((n) => n.includes('.tmp-'));

  it('saveYaml replaces via rename (new inode) and leaves no staging file', () => {
    const file = path.join(dir, 'a.yml');
    saveYaml(path.join(dir, 'a'), { n: 1 });
    const first = fs.statSync(file).ino;
    saveYaml(path.join(dir, 'a'), { n: 2 });
    expect(fs.statSync(file).ino).not.toBe(first);
    expect(loadYaml(path.join(dir, 'a'))).toEqual({ n: 2 });
    expect(stagingLeftovers()).toEqual([]);
  });

  it('saveYaml creates missing parent directories', () => {
    saveYaml(path.join(dir, 'x', 'y', 'z'), { ok: true });
    expect(loadYaml(path.join(dir, 'x', 'y', 'z'))).toEqual({ ok: true });
  });

  it('saveYaml / saveYamlToPath / writeFile preserve an existing file mode', () => {
    const y = path.join(dir, 'secret.yml');
    const t = path.join(dir, 'secret.txt');
    fs.writeFileSync(y, 'a: 1\n', { mode: 0o600 });
    fs.writeFileSync(t, 'old', { mode: 0o600 });
    fs.chmodSync(y, 0o600); fs.chmodSync(t, 0o600);
    saveYaml(path.join(dir, 'secret'), { a: 2 });
    saveYamlToPath(y, { a: 3 });
    writeFile(t, 'new');
    expect(fs.statSync(y).mode & 0o777).toBe(0o600);
    expect(fs.statSync(t).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(t, 'utf8')).toBe('new');
    expect(stagingLeftovers()).toEqual([]);
  });

  it('a failed write leaves the original intact and cleans up staging', () => {
    const file = path.join(dir, 'keep.yml');
    saveYaml(file, { keep: true });
    // A function value cannot be dumped; the write must fail before touching `file`.
    expect(() => saveYaml(file, { bad: () => 1 })).toThrow();
    expect(loadYaml(file)).toEqual({ keep: true });
    expect(stagingLeftovers()).toEqual([]);
  });
});
