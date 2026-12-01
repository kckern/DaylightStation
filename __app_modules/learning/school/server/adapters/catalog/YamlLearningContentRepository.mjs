import path from 'node:path';
import { ILearningContentRepository } from "../../application/ports/ILearningContentRepository.mjs";
import { fileSignature, listYamlFiles, loadYaml, resolveYamlPath } from '#system/utils/FileIO.mjs';

/**
 * Resolve learning documents and ordinary School banks from configured data mounts.
 *
 * Every lookup scans its directories and reads each file to find the id, so a
 * file is parsed again only when its signature (mtime, size, inode) changes:
 * card-ladder decks are looked up several times per agenda projection, and each
 * lookup used to parse every deck on the shelf (CPU profile, 2026-11-30). The
 * parsed documents are never handed out: callers get copies, as before.
 */
export class YamlLearningContentRepository extends ILearningContentRepository {
  #documentDirectories; #bankDirectories; #deckDirectories; #actionDirectories; #io;
  #parsed = new Map(); // file -> { signature, document }

  constructor({ documentDirectories, bankDirectories, deckDirectories = [], actionDirectories = [], io = {} } = {}) {
    super();
    if (!validDirectories(documentDirectories) || !validDirectories(bankDirectories)) {
      throw new Error('YamlLearningContentRepository requires documentDirectories and bankDirectories');
    }
    this.#documentDirectories = [...documentDirectories];
    this.#bankDirectories = [...bankDirectories];
    if (!Array.isArray(deckDirectories) || !deckDirectories.every((entry) => typeof entry === 'string' && entry.trim().length > 0)) {
      throw new Error('YamlLearningContentRepository deckDirectories must contain paths');
    }
    this.#deckDirectories = [...deckDirectories];
    if (!Array.isArray(actionDirectories) || !actionDirectories.every((entry) => (
      typeof entry === 'string' && entry.trim().length > 0
    ))) throw new Error('YamlLearningContentRepository actionDirectories must contain paths');
    this.#actionDirectories = [...actionDirectories];
    this.#io = {
      list: io.list ?? listYamlFiles,
      load: io.load ?? loadYaml,
      // An injected loader reads something other than the file: nothing to key on.
      // Listings name files without their extension; the signature is the
      // file's that `loadYaml` would read.
      signature: io.signature ?? (io.load ? () => null : (file) => {
        const resolved = resolveYamlPath(file);
        return resolved ? fileSignature(resolved) : null;
      }),
    };
  }

  /** The parsed file, shared: never returned to a caller without a copy. */
  #load(filePath) {
    const signature = this.#io.signature(filePath);
    const cached = signature ? this.#parsed.get(filePath) : null;
    if (cached && cached.signature === signature) return cached.document;
    const document = this.#io.load(filePath);
    if (signature) this.#parsed.set(filePath, { signature, document });
    else this.#parsed.delete(filePath);
    return document;
  }

  async getDocument(documentId) {
    return this.#find(this.#documentDirectories, 'documentId', documentId, 'document');
  }

  async getQuestionBank(bankId) {
    return this.#find(this.#bankDirectories, 'id', bankId, 'question bank');
  }

  async getFlashcardDeck(deckId) {
    return this.#find(this.#deckDirectories, 'id', deckId, 'flashcard deck');
  }

  async listFlashcardDecks() {
    const decks = new Map();
    for (const directory of this.#deckDirectories) {
      const files = [...this.#io.list(directory, { recursive: true })].sort();
      for (const relative of files) {
        const filePath = path.join(directory, relative);
        const deck = this.#load(filePath);
        if (!deck?.id) continue;
        if (decks.has(deck.id)) throw new Error(`Duplicate School flashcard deck '${deck.id}' in '${decks.get(deck.id).__path}' and '${filePath}'`);
        decks.set(deck.id, { ...deck, __path: filePath });
      }
    }
    return [...decks.values()].map(({ __path, ...deck }) => structuredClone(deck));
  }

  async getLearningAction(actionId) {
    return this.#find(this.#actionDirectories, 'actionId', actionId, 'learning action');
  }

  #find(directories, idField, wantedId, kind) {
    let match = null;
    let matchPath = null;
    for (const directory of directories) {
      const files = [...this.#io.list(directory, { recursive: true })].sort();
      for (const relative of files) {
        const filePath = path.join(directory, relative);
        const document = this.#load(filePath);
        if (!document || document[idField] !== wantedId) continue;
        if (match) throw new Error(`Duplicate School ${kind} '${wantedId}' in '${matchPath}' and '${filePath}'`);
        match = document;
        matchPath = filePath;
      }
    }
    return match ? structuredClone(match) : null;
  }
}

function validDirectories(value) {
  return Array.isArray(value) && value.length > 0
    && value.every((entry) => typeof entry === 'string' && entry.trim().length > 0);
}

export default YamlLearningContentRepository;
