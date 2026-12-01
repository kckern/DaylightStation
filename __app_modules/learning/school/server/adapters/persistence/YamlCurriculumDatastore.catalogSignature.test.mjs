import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YamlCurriculumDatastore } from "./YamlCurriculumDatastore.mjs";

const roots = [];
afterEach(() => { while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true }); });

function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

function seeded() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'curriculum-sig-')); roots.push(root);
  write(root, 'content/school/math/fractions/_index.yml', 'schema: school.course/v2\ntitle: Fractions\n');
  write(root, 'content/school/math/fractions/lessons/deep/lesson-one.yml', 'lesson:\n  unitId: f-1\n');
  const store = new YamlCurriculumDatastore({ configService: { getDataDir: () => root, getMediaDir: () => root } });
  return { root, store };
}

describe('YamlCurriculumDatastore.catalogSignature', () => {
  it('is stable when nothing changed', async () => {
    const { store } = seeded();
    const a = await store.catalogSignature();
    expect(a).toMatch(/^[0-9a-f]{40}$/);
    expect(await store.catalogSignature()).toBe(a);
  });

  it('changes when a nested lesson file is edited', async () => {
    const { root, store } = seeded();
    const a = await store.catalogSignature();
    write(root, 'content/school/math/fractions/lessons/deep/lesson-one.yml', 'lesson:\n  unitId: f-1\n  title: Edited\n');
    expect(await store.catalogSignature()).not.toBe(a);
  });

  it('changes when a file is added or deleted', async () => {
    const { root, store } = seeded();
    const a = await store.catalogSignature();
    write(root, 'content/school/math/fractions/lessons/deep/two.yml', 'x: 1\n');
    const b = await store.catalogSignature();
    expect(b).not.toBe(a);
    fs.rmSync(path.join(root, 'content/school/math/fractions/lessons/deep/two.yml'));
    expect(await store.catalogSignature()).not.toBe(b);
  });

  it('changes when a work folder is renamed', async () => {
    const { root, store } = seeded();
    const a = await store.catalogSignature();
    fs.renameSync(path.join(root, 'content/school/math/fractions'), path.join(root, 'content/school/math/ratios'));
    expect(await store.catalogSignature()).not.toBe(a);
  });

  it('a missing shelf is not an error', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'curriculum-sig-')); roots.push(root);
    const store = new YamlCurriculumDatastore({ configService: { getDataDir: () => root, getMediaDir: () => root } });
    expect(await store.catalogSignature()).toMatch(/^[0-9a-f]{40}$/);
  });
});
