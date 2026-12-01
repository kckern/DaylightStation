import path from 'node:path';
import { fileSignature, readYamlFromPath } from '#system/utils/FileIO.mjs';
import { parseMediaRef, validateLexicon, wordPackageDir } from "../../domain/cardLadder/index.mjs";

/** The file a package keeps its word lexicon in. Storage naming, so it lives with the YAML adapter. */
const LEXICON_FILE = 'lexicon.yml';

/**
 * Reads `media:<dir>/lexicon.yml` word lexicons from the School media root and
 * returns the validated lexicon: `{ package, language, gloss, program, quiz, entries }`.
 *
 * A lexicon is parsed and validated again only when its file's signature
 * (mtime, size, inode) changes. Every card-ladder deck read expands its
 * lexicon, several times per agenda projection; re-parsing and re-validating
 * the whole word list each time was ~11% of a status-board refresh (CPU
 * profile, 2026-11-30). Callers get a copy, so editing one cannot corrupt the
 * cache, and a read is never staler than the file on disk.
 */
export class YamlLexiconRepository {
  #root; #load; #signature;
  #parsed = new Map(); // file -> { signature, lexicon }
  constructor({ mediaRoot, io = {} } = {}) {
    if (typeof mediaRoot !== 'string' || !mediaRoot.trim()) throw new Error('YamlLexiconRepository requires mediaRoot');
    this.#root = path.resolve(mediaRoot);
    this.#load = io.load ?? readYamlFromPath;
    // An injected loader reads something other than the file: nothing to key on.
    this.#signature = io.signature ?? (io.load ? () => null : fileSignature);
  }

  /**
   * @param {string} ref
   * @param {{shared?: boolean}} [opts] - `shared: true` hands out the kept
   *   lexicon itself, for a caller that only reads it (deck expansion copies
   *   the fields it needs into new cards). Everyone else gets a copy.
   */
  getLexicon(ref, { shared = false } = {}) {
    const parsed = parseMediaRef(ref);
    if (!parsed.ok) throw new Error(`lexicon '${ref}': ${parsed.error}`);
    const file = path.resolve(this.#root, parsed.path);
    if (file !== this.#root && !file.startsWith(`${this.#root}${path.sep}`)) throw new Error(`lexicon '${ref}': escapes the media root`);
    const signature = this.#signature(file);
    const cached = signature ? this.#parsed.get(file) : null;
    if (cached && cached.signature === signature && cached.ref === ref) {
      return shared ? cached.lexicon : structuredClone(cached.lexicon);
    }
    const lexicon = this.#read(ref, file);
    if (signature) this.#parsed.set(file, { signature, ref, lexicon: structuredClone(lexicon) });
    else this.#parsed.delete(file);
    return lexicon;
  }

  #read(ref, file) {
    let raw;
    try { raw = this.#load(file); } catch (error) {
      throw new Error(`lexicon '${ref}': ${error?.code === 'ENOENT' ? 'not found' : error.message}`);
    }
    // The adapter owns the on-disk document name; the domain only sees the package directory.
    if (path.basename(file) !== LEXICON_FILE) throw new Error(`lexicon '${ref}': a lexicon document must be named ${LEXICON_FILE}`);
    const { errors, lexicon } = validateLexicon(raw);
    if (errors.length) throw new Error(`lexicon '${ref}': ${errors.join('; ')}`);
    // The package id keys learner status and recordings. Pinning it to the
    // lexicon's own directory means two lexicons can never share a status file.
    const dir = wordPackageDir(ref);
    const expected = dir ? path.posix.basename(dir) : null;
    if (lexicon.package !== expected) {
      throw new Error(`lexicon '${ref}': package '${lexicon.package}' must match its directory name '${expected}'`);
    }
    return lexicon;
  }
}
export default YamlLexiconRepository;
