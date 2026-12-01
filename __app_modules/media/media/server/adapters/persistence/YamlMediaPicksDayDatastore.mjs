/**
 * YamlMediaPicksDayDatastore — the start page's picks for today, per household,
 * so a restart on the same day reads the same picks (MediaPicksService).
 *
 *   household[-{id}]/media/picks-today.yml
 *     { date: 'YYYY-MM-DD', items: [ {id, kind, type, title, thumbnail, reason: {code, text}, ...} ],
 *       watched: [contentId] }
 *
 * One file, overwritten when the local date changes; a missing file reads as
 * "no day yet".
 */
import path from 'path';
import { readHouseholdYamlFile, writeHouseholdYamlFile } from './HouseholdYamlFile.mjs';

export class YamlMediaPicksDayDatastore {
  /** @param {{configService: Object}} config - resolves household paths */
  constructor({ configService } = {}) {
    if (!configService?.getHouseholdPath) throw new TypeError('YamlMediaPicksDayDatastore requires configService');
    this.configService = configService;
  }

  _path(householdId) {
    return path.join(this.configService.getHouseholdPath('media', householdId), 'picks-today');
  }

  async load(householdId) {
    const { found, value } = readHouseholdYamlFile(this._path(householdId));
    if (!found || !value || typeof value !== 'object') return null;
    const date = value.date instanceof Date ? value.date.toISOString().slice(0, 10) : value.date;
    if (typeof date !== 'string' || !Array.isArray(value.items)) return null;
    return { date, items: value.items, watched: Array.isArray(value.watched) ? value.watched : [] };
  }

  async save(householdId, day) {
    writeHouseholdYamlFile(this._path(householdId), {
      date: day.date, items: day.items, watched: day.watched || [],
    });
  }
}

export default YamlMediaPicksDayDatastore;
