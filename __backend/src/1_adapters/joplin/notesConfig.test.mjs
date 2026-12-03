import { describe, expect, it } from 'vitest';
import { resolveNotesConfig } from './notesConfig.mjs';

const file = (o) => (service) => (service === 'joplin' ? o : undefined);
const full = { data_api_url: 'http://f', data_api_token: 'ft', owner: 'fo' };
const env = { JOPLIN_DATA_API_URL: 'http://e', JOPLIN_DATA_API_TOKEN: 'et', JOPLIN_OWNER: 'eo' };

describe('resolveNotesConfig', () => {
  it('file wins over env', () => {
    expect(resolveNotesConfig({ getHouseholdAuth: file(full), env })).toMatchObject({ source: 'file', url: 'http://f', token: 'ft', owner: 'fo', missing: [] });
  });
  it('falls back to env', () => {
    expect(resolveNotesConfig({ getHouseholdAuth: file({}), env })).toMatchObject({ source: 'env', url: 'http://e', token: 'et', owner: 'eo', missing: [] });
  });
  it('treats empty strings as unset', () => {
    const r = resolveNotesConfig({ getHouseholdAuth: file({ data_api_url: '', data_api_token: '  ', owner: '' }), env });
    expect(r).toMatchObject({ source: 'env', url: 'http://e' });
  });
  it('reports none and names missing keys', () => {
    const r = resolveNotesConfig({ getHouseholdAuth: file({ data_api_url: 'http://f' }), env: {} });
    expect(r.missing).toEqual(['data_api_token', 'owner']);
    expect(resolveNotesConfig({ env: {} }).source).toBe('none');
  });
});
