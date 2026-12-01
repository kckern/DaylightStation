import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { YamlTokenRegistry } from './YamlTokenRegistry.mjs';

// 2026-11-30 perf: the directory walk behind `liveAccessCodes` (every agenda
// build and preview) parses a record again only when its file's signature
// changes. The answer must follow the disk exactly.
const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const T = Date.parse('2026-11-30T12:00:00Z');
const record = (token, accessCode) => ({
  token, tokenClass: 'subject_next', subject: { learnerId: 'kid1', subject: 'reading' }, accessCode,
  accessCodeExpiresAt: new Date(T + 3_600_000).toISOString(), expiresAt: new Date(T + 3_600_000).toISOString(),
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'school-tokens-')); roots.push(root);
  const registry = new YamlTokenRegistry({ configService: { getHouseholdPath: () => root }, now: () => T });
  await registry.put(record('sch:TOKENAAAA', '111111'));
  await registry.put(record('sch:TOKENBBBB', '222222'));
  return { root, registry };
}

describe('YamlTokenRegistry walk cache', () => {
  it('reads the same live codes walk after walk', async () => {
    const { registry } = await fixture();
    expect([...await registry.liveAccessCodes()].sort()).toEqual(['111111', '222222']);
    expect([...await registry.liveAccessCodes()].sort()).toEqual(['111111', '222222']);
  });

  it('sees a record replaced on disk, a revocation, and a deleted file at the next walk', async () => {
    const { root, registry } = await fixture();
    await registry.liveAccessCodes();
    // Someone else rewrites a record (a new inode renamed into place).
    const fileA = path.join(root, 'TOKENAAAA.yml');
    const changed = { ...yaml.load(await readFile(fileA, 'utf8')), accessCode: '333333' };
    await writeFile(`${fileA}.tmp`, yaml.dump(changed));
    await rename(`${fileA}.tmp`, fileA);
    expect([...await registry.liveAccessCodes()].sort()).toEqual(['222222', '333333']);
    await registry.revoke('sch:TOKENBBBB', { at: new Date(T).toISOString() });
    expect([...await registry.liveAccessCodes()]).toEqual(['333333']);
    await unlink(fileA);
    expect([...await registry.liveAccessCodes()]).toEqual([]);
  });
});
