/**
 * registerTextCatalogSources wires ReadalongAdapter's resolveTalk to the registry's
 * local-content adapter (spec B7): readalong:talks/… answers the talk:… item. Real
 * registry, real adapters, real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentSourceRegistry } from '../adapters/ContentSourceRegistry.mjs';
import { LocalContentAdapter } from '../adapters/providers/local-content/LocalContentAdapter.mjs';
import { registerTextCatalogSources } from './installation.mjs';

let root;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'install-text-'));
  const talk = path.join(root, 'content/readalong/talks/ldsgc/ldsgc202510/26.yaml');
  fs.mkdirSync(path.dirname(talk), { recursive: true });
  fs.writeFileSync(talk, 'title: A Talk\nspeaker: By Elder A\ncontent: [One.]\n');
  fs.mkdirSync(path.join(root, 'media'), { recursive: true });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

function build({ withLocal }) {
  const registry = new ContentSourceRegistry();
  if (withLocal) {
    registry.register(
      new LocalContentAdapter({ dataPath: path.join(root, 'content'), mediaPath: path.join(root, 'media'), contentRegistry: registry }),
      { category: 'local', provider: 'local-content' }
    );
  }
  registerTextCatalogSources(registry, {
    readalong: { dataPath: path.join(root, 'content/readalong'), mediaPath: path.join(root, 'media') },
  }, null);
  return registry;
}

describe('registerTextCatalogSources talk wiring', () => {
  it('readalong:talks/… answers the local-content talk: item', async () => {
    const registry = build({ withLocal: true });
    const item = await registry.get('readalong').getItem('readalong:talks/ldsgc/ldsgc202510/26');
    expect(item?.id).toBe('talk:ldsgc/ldsgc202510/26');
    expect(item?.mediaUrl).toBe('/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/26');
  });

  it('answers no item when the house has no local content', async () => {
    const registry = build({ withLocal: false });
    expect(await registry.get('readalong').getItem('readalong:talks/ldsgc/ldsgc202510/26')).toBeNull();
  });
});

describe('registerTextCatalogSources text search wiring', () => {
  it('the text: source searches the words in the text once its warm-up built the index', async () => {
    const poem = path.join(root, 'content/readalong/poetry/remedy/01.yaml');
    fs.mkdirSync(path.dirname(poem), { recursive: true });
    fs.writeFileSync(poem, "title: The Peace of Wild Things\nauthor: Wendell Berry\nverses: [['When despair for the world grows in me']]\n");
    const registry = build({ withLocal: true });
    const text = registry.get('text');
    expect(typeof text.search).toBe('function');
    expect((await text.search({ text: 'despair for the world' })).items).toEqual([]);
    await text.prepareSearch();
    const { items } = await text.search({ text: 'despair for the world' });
    expect(items.map(i => [i.id, i.metadata.match.kind])).toEqual([['readalong:poetry/remedy/01', 'phrase']]);
  });
});
