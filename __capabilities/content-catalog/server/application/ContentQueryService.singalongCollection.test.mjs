/**
 * Singalong search covers every collection (hymns, Primary songs, sacred) unless the
 * query narrows it: `singalong.collection` (the phone sends `hymn`), or a prefix alias
 * (`primary:<text>` → Primary songs only, `hymn:<text>` → hymns only). Real registry,
 * real gateway, real alias resolver, real SingalongAdapter on a temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentSourceRegistry } from '../adapters/ContentSourceRegistry.mjs';
import { RegistryContentCatalogGateway } from '../adapters/RegistryContentCatalogGateway.mjs';
import { SingalongAdapter } from '../adapters/providers/singalong/SingalongAdapter.mjs';
import { ContentQueryAliasResolver } from './services/ContentQueryAliasResolver.mjs';
import { ContentQueryService } from './ContentQueryService.mjs';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
let root;
let svc;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-singalong-'));
  const song = (coll, file, body) => {
    fs.mkdirSync(path.join(root, 'data', coll), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', coll, file), body);
  };
  song('hymn', '0002-the-spirit-of-god.yml', "title: The Spirit of God\nverses: [['The Spirit of God like a fire is burning']]\n");
  song('hymn', '0301-i-am-a-child-of-god.yml', "title: I Am a Child of God\nverses: [['I am a child of God']]\n");
  song('primary', '0002-i-am-a-child-of-god.yml', "title: I Am a Child of God\nverses: [['I am a child of God']]\n");
  fs.mkdirSync(path.join(root, 'media'), { recursive: true });

  const registry = new ContentSourceRegistry();
  registry.register(new SingalongAdapter({ dataPath: path.join(root, 'data'), mediaPath: path.join(root, 'media') }),
    { category: 'singalong', provider: 'singalong' });
  const prefixAliases = { hymn: 'singalong:hymn', primary: 'singalong:primary' };
  const contentCatalog = new RegistryContentCatalogGateway({ registry, prefixAliases, logger: quiet });
  const aliasResolver = new ContentQueryAliasResolver({ contentCatalog, prefixAliases });
  svc = new ContentQueryService({ contentCatalog, aliasResolver, prefixAliases, logger: quiet });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const ids = async (query) => (await svc.search(query)).items.map(i => i.id).sort();

describe('ContentQueryService.search: singalong collections', () => {
  it('an unscoped search finds Primary songs as well as hymns', async () => {
    expect(await ids({ text: 'child of god' })).toEqual(['singalong:hymn/301', 'singalong:primary/2']);
  });

  it('singalong.collection narrows to one collection', async () => {
    expect(await ids({ text: 'child of god', 'singalong.collection': 'hymn' })).toEqual(['singalong:hymn/301']);
  });

  it('primary:<text> searches the Primary songs only', async () => {
    expect(await ids({ text: 'primary:child' })).toEqual(['singalong:primary/2']);
  });

  it('hymn:<text> searches the hymns only', async () => {
    expect(await ids({ text: 'hymn:god' })).toEqual(['singalong:hymn/2', 'singalong:hymn/301']);
  });

  it('the stream answers the same narrowing', async () => {
    const seen = [];
    for await (const ev of svc.searchStream({ text: 'primary:child' })) {
      if (ev.event === 'results') seen.push(...ev.items.map(i => i.id));
    }
    expect(seen).toEqual(['singalong:primary/2']);
  });
});
