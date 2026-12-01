import path from 'path';
import { ensureDir, fileSignature, listDirsMatching, listYamlFiles, loadYamlSafe, saveYaml } from '#system/utils/FileIO.mjs';

// Parsed runs at most; a household with more re-parses the oldest it dropped.
const MAX_PARSED = 4_096;

export class YamlSkylineGliderRunDatastore {
  // file -> { signature, record }. Every run is parsed once per change of its
  // file (mtime, size, inode): the Gem Board's glider achievements list every
  // run on each fresh read, ~330 files and ~50 ms of YAML a time (2026-12-01).
  // Readers get copies; a failed read or parse is never kept.
  #parsed = new Map();

  constructor({ configService } = {}) {
    if (!configService) throw new Error('YamlSkylineGliderRunDatastore requires configService');
    this.configService = configService;
  }
  _base(householdId) { return this.configService.getHouseholdPath('fitness/log/skyline-glider', householdId); }
  _date(record) { return String(record?.run?.started_at || '').slice(0, 10); }
  async create(record, householdId) {
    const dir = path.join(this._base(householdId), this._date(record));
    ensureDir(dir);
    const file = path.join(dir, record.run.id);
    saveYaml(file, record);
    return `${file}.yml`;
  }
  async findById(runId, householdId) {
    for (const date of this._dates(householdId)) {
      const found = loadYamlSafe(path.join(this._base(householdId), date, runId));
      if (found) return found;
    }
    return null;
  }
  async findByDate(date, householdId) {
    const dir = path.join(this._base(householdId), date);
    return listYamlFiles(dir).map((id) => this.#load(path.join(dir, id))).filter(Boolean);
  }
  #load(base) {
    const file = `${base}.yml`;
    const signature = fileSignature(file);
    const hit = this.#parsed.get(file);
    if (signature && hit?.signature === signature) return structuredClone(hit.record);
    const record = loadYamlSafe(base);
    if (!signature || !record) { this.#parsed.delete(file); return record; }
    this.#parsed.delete(file);
    this.#parsed.set(file, { signature, record: structuredClone(record) });
    while (this.#parsed.size > MAX_PARSED) this.#parsed.delete(this.#parsed.keys().next().value);
    return record;
  }
  async findAll(householdId) {
    return (await Promise.all(this._dates(householdId).map((date) => this.findByDate(date, householdId)))).flat();
  }
  _dates(householdId) {
    return listDirsMatching(this._base(householdId), /^\d{4}-\d{2}-\d{2}$/);
  }
}
