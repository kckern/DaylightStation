import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YamlCurriculumDatastore } from "./YamlCurriculumDatastore.mjs";

const roots = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

function seeded() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'curriculum-cache-')); roots.push(root);
  write(root, 'content/school/math/fractions/_index.yml', 'schema: school.course/v2\ntitle: Fractions\n');
  write(root, 'content/school/math/fractions/lesson-one.yml',
    'lesson:\n  unitId: fractions-1\n  title: Halves\n  subject: math\n  tags: [a, b]\n');
  write(root, 'content/school/math/fractions/lesson-two.yml',
    'lesson:\n  unitId: fractions-2\n  title: Quarters\n  subject: math\n');
  const store = new YamlCurriculumDatastore({ configService: { getDataDir: () => root, getMediaDir: () => root } });
  return { root, store };
}

// 2026-11-30 perf: every catalog reload (15 s TTL above this adapter) parsed
// every curriculum file twice. Unchanged files are now parsed once.
describe('YamlCurriculumDatastore parse cache', () => {
  it('a repeated listing parses nothing that has not changed', async () => {
    const { store } = seeded();
    const first = await store.listUnits();
    const load = vi.spyOn(yaml, 'load');
    const second = await store.listUnits();
    expect(load).not.toHaveBeenCalled();
    expect(second).toEqual(first);
    expect(first.items.map((item) => item.id)).toEqual(['fractions-1', 'fractions-2']);
  });

  it('an edited lesson is seen on the next listing', async () => {
    const { root, store } = seeded();
    await store.listUnits();
    write(root, 'content/school/math/fractions/lesson-one.yml',
      'lesson:\n  unitId: fractions-1\n  title: Halves, revised\n  subject: math\n');
    const titles = (await store.listUnits()).items.map((item) => item.raw.title);
    expect(titles).toContain('Halves, revised');
  });

  it('hands out copies, so a caller normalising a unit cannot change the next listing', async () => {
    const { store } = seeded();
    const first = await store.listUnits();
    first.items[0].raw.tags.push('mutated');
    first.items[0].raw.title = 'mutated';
    const work = await store.getWork('math/fractions');
    work.title = 'mutated';
    const again = await store.listUnits();
    expect(again.items[0].raw).toMatchObject({ title: 'Halves', tags: ['a', 'b'] });
    expect((await store.getWork('math/fractions')).title).toBe('Fractions');
  });
});
