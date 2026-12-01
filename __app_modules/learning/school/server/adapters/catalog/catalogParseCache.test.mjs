import { mkdtemp, mkdir, rm, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dump } from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YamlLearningContentRepository } from "./YamlLearningContentRepository.mjs";
import { YamlLexiconRepository } from "./YamlLexiconRepository.mjs";
import { readYamlFromPath, loadYaml, resolveYamlPath } from '#system/utils/FileIO.mjs';

// 2026-11-30 perf: lexicons and catalog files are parsed again only when the
// file's signature changes. A read is never staler than the disk, and callers
// get copies they may edit.
const LEXICON = {
  schema: 'school.word-lexicon/v2',
  package: 'korean-vocab',
  language: { code: 'ko', name: 'Korean' },
  gloss: { code: 'en', name: 'English' },
  program: { title: 'Korean words' },
  entries: [{ id: 'gawi', kind: 'word', group: 'week-01', term: '가위', gloss: 'Scissors', pronunciation: null, decoys: { term: ['가지', '바위', '가방'], gloss: ['Knife', 'Tape', 'Ruler'] } }],
};
const REF = 'media:language/korean-vocab/lexicon.yml';
const DECK = { schema: 'school.flashcard-deck/v1', id: 'biology/cells', title: 'Cells', cards: [{ cardId: 'cell', front: { blocks: [] }, back: { blocks: [] } }] };

let root;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'catalog-cache-'));
  await mkdir(path.join(root, 'media/language/korean-vocab'), { recursive: true });
  await mkdir(path.join(root, 'decks'), { recursive: true });
  await writeFile(path.join(root, 'media/language/korean-vocab/lexicon.yml'), dump(LEXICON));
  await writeFile(path.join(root, 'decks/cells.yml'), dump(DECK));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

// Replace a file the way the app's writers do (a new inode renamed into place).
async function replace(file, value) {
  await writeFile(`${file}.tmp`, dump(value));
  await rename(`${file}.tmp`, file);
}

describe('YamlLexiconRepository parse cache', () => {
  it('parses a lexicon once per change, hands out copies, and sees an edit at once', async () => {
    const load = vi.fn((file) => readYamlFromPath(file));
    const { fileSignature } = await import('#system/utils/FileIO.mjs');
    const repo = new YamlLexiconRepository({ mediaRoot: path.join(root, 'media'), io: { load, signature: fileSignature } });
    const first = repo.getLexicon(REF);
    first.entries.get('gawi').gloss = 'tampered';
    const second = repo.getLexicon(REF);
    expect(second.entries.get('gawi').gloss).toBe('Scissors');
    expect(load).toHaveBeenCalledTimes(1);
    await replace(path.join(root, 'media/language/korean-vocab/lexicon.yml'),
      { ...LEXICON, entries: [{ ...LEXICON.entries[0], gloss: 'Shears' }] });
    expect(repo.getLexicon(REF).entries.get('gawi').gloss).toBe('Shears');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a missing lexicon still reports not found, every time', () => {
    const repo = new YamlLexiconRepository({ mediaRoot: path.join(root, 'media') });
    expect(() => repo.getLexicon('media:language/nope/lexicon.yml')).toThrow('not found');
    expect(() => repo.getLexicon('media:language/nope/lexicon.yml')).toThrow('not found');
  });

  it('an injected loader without a signature is read every time', () => {
    const load = vi.fn(() => structuredClone(LEXICON));
    const repo = new YamlLexiconRepository({ mediaRoot: path.join(root, 'media'), io: { load } });
    repo.getLexicon(REF);
    repo.getLexicon(REF);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('YamlLearningContentRepository parse cache', () => {
  function repo(load) {
    return new YamlLearningContentRepository({
      documentDirectories: [path.join(root, 'docs')], bankDirectories: [path.join(root, 'banks')],
      deckDirectories: [path.join(root, 'decks')],
      ...(load ? { io: { load, signature: (file) => fileSig(resolveYamlPath(file) ?? file) } } : {}),
    });
  }
  let fileSig;
  beforeEach(async () => { ({ fileSignature: fileSig } = await import('#system/utils/FileIO.mjs')); });

  it('parses each deck file once per change and never hands out the cached copy', async () => {
    const load = vi.fn((file) => loadYaml(file));
    const content = repo(load);
    const deck = await content.getFlashcardDeck('biology/cells');
    deck.title = 'tampered';
    expect((await content.getFlashcardDeck('biology/cells')).title).toBe('Cells');
    const listed = await content.listFlashcardDecks();
    listed[0].title = 'tampered';
    expect((await content.listFlashcardDecks())[0].title).toBe('Cells');
    expect(load).toHaveBeenCalledTimes(1);
    await replace(path.join(root, 'decks/cells.yml'), { ...DECK, title: 'Cells and organelles' });
    expect((await content.getFlashcardDeck('biology/cells')).title).toBe('Cells and organelles');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a new deck on the shelf is found on the next read', async () => {
    const content = repo();
    expect(await content.getFlashcardDeck('biology/atoms')).toBeNull();
    await writeFile(path.join(root, 'decks/atoms.yml'), dump({ ...DECK, id: 'biology/atoms', title: 'Atoms' }));
    expect((await content.getFlashcardDeck('biology/atoms')).title).toBe('Atoms');
  });
});
