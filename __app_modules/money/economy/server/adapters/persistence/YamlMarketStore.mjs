/**
 * YAML persistence for the household market (spec §3.5). Dumb storage, no
 * policy. Layout under <baseDir> (data/household/apps/economy/market/):
 *
 *   journal/{YYYY-MM-DD}.yml  append-only transactions, sharded by txn date
 *   state/{collection}.yml    mutable projections: entitlements, grants,
 *                             intents, instruments, accounts, approvals, quotes
 *   balances.yml              rebuildable cache of the folded journal
 *
 * One household lock serializes every read-check-write. It is reentrant
 * inside its running body (AsyncLocalStorage), like the per-user ledger lock.
 * Every write is staged then renamed. A journal shard that does not parse is
 * never appended to and a strict read throws CORRUPT_JOURNAL.
 */
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loadYaml, saveYamlToPathAtomic, fileExists, dirExists, listEntries } from '#system/utils/FileIO.mjs';

const queues = new Map();
const held = new AsyncLocalStorage();

function holds(key) {
  for (let t = held.getStore(); t; t = t.parent) if (t.live && t.key === key) return true;
  return false;
}
function enqueue(key, fn) {
  const run = (queues.get(key) ?? Promise.resolve()).then(() => {
    const token = { key, live: true, parent: held.getStore() };
    return held.run(token, async () => { try { return await fn(); } finally { token.live = false; } });
  });
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

export class MarketStoreError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'MarketStoreError'; this.code = code; this.details = details; }
}

function writeAtomic(file, value) {
  saveYamlToPathAtomic(file, value, { noRefs: true, lineWidth: 160 });
}

function readYaml(file, { strict = false } = {}) {
  if (!fileExists(file)) return null;
  try {
    return loadYaml(file);
  } catch (e) {
    if (strict) throw new MarketStoreError('CORRUPT_JOURNAL', `cannot parse ${path.basename(file)}: ${e.message}`, { file });
    return null;
  }
}

export class YamlMarketStore {
  #base;
  #key;

  /** @param {{ baseDir: string }} opts */
  constructor({ baseDir }) {
    if (!baseDir) throw new MarketStoreError('MISSING_DEPENDENCY', 'YamlMarketStore requires baseDir');
    this.#base = baseDir;
    this.#key = `market:${path.resolve(baseDir)}`;
  }

  get baseDir() { return this.#base; }

  /** Run fn under the household market lock (reentrant). */
  withLock(fn) {
    return holds(this.#key) ? Promise.resolve().then(fn) : enqueue(this.#key, fn);
  }

  #shard(day) { return path.join(this.#base, 'journal', `${day}.yml`); }
  #state(name) { return path.join(this.#base, 'state', `${name}.yml`); }

  /** Append transactions (all to their date shards) atomically per shard. */
  async appendTransactions(txns) {
    return this.withLock(() => {
      const byDay = new Map();
      for (const t of txns) {
        const day = String(t.at).slice(0, 10);
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push(t);
      }
      for (const [day, list] of byDay) {
        const file = this.#shard(day);
        const existing = readYaml(file, { strict: true });
        if (existing != null && !Array.isArray(existing)) throw new MarketStoreError('CORRUPT_JOURNAL', `${day}.yml is not a list`, { file });
        writeAtomic(file, [...(existing || []), ...list]);
      }
      return txns;
    });
  }

  /** Every transaction, oldest first. strict throws on a bad shard. */
  readJournal({ strict = false, fromDay = null } = {}) {
    const dir = path.join(this.#base, 'journal');
    if (!dirExists(dir)) return [];
    const days = listEntries(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.yml$/.test(f)).sort();
    const out = [];
    for (const f of days) {
      if (fromDay && f.slice(0, 10) < fromDay) continue;
      const v = readYaml(path.join(dir, f), { strict });
      if (v == null) continue;
      if (!Array.isArray(v)) { if (strict) throw new MarketStoreError('CORRUPT_JOURNAL', `${f} is not a list`); continue; }
      out.push(...v);
    }
    return out;
  }

  /** A state collection: a map keyed by id. */
  readState(name) { const v = readYaml(this.#state(name)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  writeState(name, value) { return this.withLock(() => writeAtomic(this.#state(name), value)); }
  /** Read-modify-write one collection under the lock. */
  updateState(name, fn) {
    return this.withLock(async () => {
      const cur = this.readState(name);
      const next = await fn(cur);
      writeAtomic(this.#state(name), next ?? cur);
      return next ?? cur;
    });
  }

  readBalances() { return readYaml(path.join(this.#base, 'balances.yml')) || null; }
  writeBalances(value) { writeAtomic(path.join(this.#base, 'balances.yml'), value); }
}
