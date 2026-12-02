/**
 * YamlOccasionsStore — the household's occasions as last worked out
 * (OccasionsService.rebuild), read by the start page:
 *
 *   household[-{id}]/history/media-occasions.yml
 *     { builtAt: ISO, model: string|null,
 *       occasions: [ {id, name, source, listKind, target, verdict, confidence, decidedBy,
 *                     mode, usualScreen, usualWeekdays, usualHour, evidence} ] }
 *
 * One file, replaced whole on each successful rebuild. A missing or unreadable
 * file reads as null (no occasions yet). Every start-page read loads it, so the
 * parsed file is kept per household and read again only when its modification
 * time changes.
 */
import fs from 'fs';
import path from 'path';
import { resolveYamlPathStrict } from '#system/utils/FileIO.mjs';
import { readHouseholdYamlFile, writeHouseholdYamlFile } from './HouseholdYamlFile.mjs';

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' && value ? value : null;
}

export class YamlOccasionsStore {
  /** @param {{configService: Object}} deps - resolves household paths */
  constructor({ configService } = {}) {
    if (!configService?.getHouseholdPath) throw new TypeError('YamlOccasionsStore requires configService');
    this.configService = configService;
  }

  _path(householdId) {
    return path.join(this.configService.getHouseholdPath('history', householdId), 'media-occasions');
  }

  #cache = new Map();

  async load(householdId) {
    const base = this._path(householdId);
    const file = resolveYamlPathStrict(base);
    const mtimeMs = file ? fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null : null;
    const key = householdId ?? '';
    const cached = this.#cache.get(key);
    if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached.doc;
    const doc = this.#read(base);
    this.#cache.set(key, { file, mtimeMs, doc });
    return doc;
  }

  #read(base) {
    const { found, value } = readHouseholdYamlFile(base);
    if (!found || !value || typeof value !== 'object' || !Array.isArray(value.occasions)) return null;
    const builtAt = iso(value.builtAt);
    if (!builtAt) return null;
    return { builtAt, model: typeof value.model === 'string' ? value.model : null, occasions: value.occasions };
  }

  async save(householdId, doc) {
    writeHouseholdYamlFile(this._path(householdId), {
      builtAt: doc.builtAt, model: doc.model ?? null, occasions: doc.occasions ?? [],
    });
  }
}

export default YamlOccasionsStore;
