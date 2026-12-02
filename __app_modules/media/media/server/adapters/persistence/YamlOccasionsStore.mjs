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
 * file reads as null (no occasions yet).
 */
import path from 'path';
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

  async load(householdId) {
    const { found, value } = readHouseholdYamlFile(this._path(householdId));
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
