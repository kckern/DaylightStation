/**
 * Writes the `market:` block of the household economy config file
 * (`household/economy/config.yml`) for the Admin, leaving every other key and
 * every comment as written.
 *
 * Each save is guarded by a revision (first 12 hex of the file's sha1): a save
 * whose base revision no longer matches the file throws STALE_DRAFT, so a hand
 * edit made while a draft was open is never overwritten. Before writing, the
 * current text is copied to `historyDir/NNNN.yml` with a one-line header
 * (`# saved <iso> by <actor>: <summary>`), which `history()` lists and
 * `readHistory(n)` reads back for a rollback. Comments outside `market:` are
 * kept; comments inside the `market:` block are not (the block is rebuilt).
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { readTextFromPath, writeFileAtomic, ensureDir, listEntries, fileExists } from '#system/utils/FileIO.mjs';

const HEADER = /^# saved (\S+) by (.*?): (.*)$/;
const COPY = /^(\d{4,})\.yml$/;

const fail = (code, message) => Object.assign(new Error(message), { code });
const oneLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
// the header is "by <actor>: <summary>", so the actor cannot hold a colon
const actorOf = (v) => oneLine(v).replace(/:/g, '-') || 'unknown';

/** Parse YAML text to a plain object; syntax errors or a non-map root are CONFIG_UNREADABLE. */
function parseText(text, what) {
  const doc = parseDocument(text);
  if (doc.errors?.length) throw fail('CONFIG_UNREADABLE', `${what} does not parse: ${doc.errors[0].message}`);
  const value = doc.toJS() ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) throw fail('CONFIG_UNREADABLE', `${what} is not a map`);
  return { doc, value };
}
const revisionOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

export class YamlEconomyConfigWriter {
  #filePath; #historyDir; #clock;

  constructor({ filePath, historyDir, clock = () => Date.now() }) {
    if (!filePath || !historyDir) throw new Error('YamlEconomyConfigWriter needs filePath and historyDir');
    this.#filePath = filePath;
    this.#historyDir = historyDir;
    this.#clock = clock;
  }

  read() {
    const text = fileExists(this.#filePath) ? readTextFromPath(this.#filePath) : '';
    const { value } = parseText(text, 'economy config');
    return { text, revision: revisionOf(text), doc: value };
  }

  writeMarket({ market, baseRevision, actor, summary }) {
    const { text, revision } = this.read();
    if (revision !== baseRevision) {
      throw Object.assign(fail('STALE_DRAFT', 'the economy config changed since this draft was started'), { details: { baseRevision, revision } });
    }
    // Build and serialize the new text first, so a failure leaves no history copy behind.
    const { doc } = parseText(text, 'economy config');
    let next;
    try {
      if (doc.contents == null) doc.contents = doc.createNode({});
      doc.set('market', doc.createNode(market, { aliasDuplicateObjects: false }));
      next = String(doc);
    } catch (e) {
      throw Object.assign(fail('CONFIG_UNWRITABLE', `economy config cannot be rewritten: ${e.message}`), { cause: e });
    }

    const historyNumber = this.#nextNumber();
    const header = `# saved ${new Date(this.#clock()).toISOString()} by ${actorOf(actor)}: ${oneLine(summary)}\n`;
    ensureDir(this.#historyDir);
    writeFileAtomic(this.#copyPath(historyNumber), header + text);
    writeFileAtomic(this.#filePath, next);
    return { revision: revisionOf(next), historyNumber };
  }

  history() {
    return this.#numbers().sort((a, b) => b - a).map((n) => {
      const first = readTextFromPath(this.#copyPath(n)).split('\n', 1)[0];
      const m = HEADER.exec(first);
      return { n, savedAt: m?.[1] ?? null, actor: m?.[2] ?? null, summary: m?.[3] ?? null };
    });
  }

  readHistory(n) {
    const file = this.#copyPath(Number(n));
    if (!Number.isInteger(Number(n)) || !fileExists(file)) throw fail('NO_HISTORY', `no saved copy ${n}`);
    return parseText(readTextFromPath(file), `saved copy ${n}`).value.market ?? {};
  }

  #numbers() {
    return listEntries(this.#historyDir).map((f) => COPY.exec(f)).filter(Boolean).map((m) => Number(m[1]));
  }

  #nextNumber() { return Math.max(0, ...this.#numbers()) + 1; }

  #copyPath(n) { return path.join(this.#historyDir, `${String(n).padStart(4, '0')}.yml`); }
}
