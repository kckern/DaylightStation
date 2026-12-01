import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

// The backend loads these with plain Node, which (unlike vitest) refuses extensionless imports such as
// the browser logger's. A use case that reaches browser code fails the whole app at startup
// (2026-11-30: ContentFilterReview imported the browser resolver). Import each in a real Node process.
const here = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['ContentFilterReview.mjs', 'ContentFilterLibrary.mjs', 'ContentFilterScenes.mjs', 'GetContentFilter.mjs', 'ContentFilterArt.mjs'];

describe('content-filter use cases load in plain Node (as the backend does)', () => {
  it.each(MODULES)('%s imports', (name) => {
    const url = new URL(`file://${path.join(here, name)}`).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)});`], { encoding: 'utf8', timeout: 30000 });
    expect(r.stderr.split('\n').find((l) => /Error/.test(l)) ?? null).toBeNull();
    expect(r.status).toBe(0);
  });
});
