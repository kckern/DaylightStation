import { describe, expect, it, vi } from 'vitest';
import { LegacyLocalContentService } from "./LegacyLocalContentService.mjs";

function repository(overrides = {}) {
  return {
    isConfigured: () => true,
    resolveScripture: () => ({ volume: 'bom', version: 'se', verseId: '31103' }),
    getItem: vi.fn(async () => ({
      id: '31103', title: '1 Nephi 1', duration: 12,
      metadata: { reference: '1 Nephi 1', verses: [{ text: 'I, Nephi' }] },
    })),
    generateScriptureReference: () => '1 Nephi 1',
    resolveAudioDuration: async () => 0,
    ...overrides,
  };
}

describe('LegacyLocalContentService', () => {
  it('returns a semantic scripture result with no HTTP envelope or API URL', async () => {
    const result = await new LegacyLocalContentService({ repository: repository() }).getScripture('1-nephi-1');
    expect(result).toEqual({
      kind: 'found',
      value: {
        input: '1-nephi-1', reference: '1 Nephi 1', volume: 'bom', version: 'se',
        verseId: '31103', assetId: 'bom/se/31103', duration: 12, verses: [{ text: 'I, Nephi' }],
      },
    });
    expect(result).not.toHaveProperty('status');
    expect(result).not.toHaveProperty('body');
    expect(JSON.stringify(result)).not.toContain('/api/');
  });

  it('uses semantic invalid, missing, and unconfigured outcomes', async () => {
    const invalid = new LegacyLocalContentService({ repository: repository({ resolveScripture: () => null }) });
    const missing = new LegacyLocalContentService({ repository: repository({ getItem: async () => null }) });
    const unconfigured = new LegacyLocalContentService({ repository: repository({ isConfigured: () => false }) });
    expect(await invalid.getScripture('bad')).toEqual({ kind: 'invalid', input: 'bad' });
    expect(await missing.getScripture('1-nephi-1')).toEqual({ kind: 'not_found', input: '1-nephi-1', resolved: 'bom/se/31103' });
    expect(await unconfigured.getScripture('1-nephi-1')).toEqual({ kind: 'unconfigured' });
  });

  it('getTalk answers the speaker line as written, office included', async () => {
    const talk = { id: 'talk:ldsgc/ldsgc202504/13', title: 'T', mediaUrl: '/v', duration: 600, subtitle: 'By Elder X • Of the Seventy',
      metadata: { speaker: 'Elder X', office: 'Of the Seventy', content: [] } };
    const svc = new LegacyLocalContentService({ repository: repository({ getItem: async () => talk }) });
    const r = await svc.getTalk('ldsgc/ldsgc202504/13');
    expect(r.value.speaker).toBe('By Elder X • Of the Seventy');
  });

  describe('getTalk on a conference', () => {
    const child = (n, title) => ({ id: `talk:ldsgc/ldsgc202604/${n}`, localId: `ldsgc/ldsgc202604/${n}`, title, mediaUrl: `/v/${n}`, duration: 60 });
    const conference = (children, progress) => repository({
      getItem: async () => ({ id: 'talk:ldsgc/ldsgc202604', itemType: 'container' }),
      getList: async () => ({ children }),
      filterPlayableTalks: list => list,
      getTalkProgress: async () => progress,
      resolveTalkDuration: async () => 0,
    });

    // As LocalContentAdapter._selectFromFolder: a non-talk (isNonTalkTitle) is never the pick while there are talks.
    it('never picks a non-talk while the conference has talks', async () => {
      const children = [child(11, 'Sustaining of General Authorities'), child(12, 'A Real Talk'), child(13, 'Introduction')];
      for (const progress of [null, []]) {
        const r = await new LegacyLocalContentService({ repository: conference(children, progress) }).getTalk('ldsgc/ldsgc202604');
        expect(r.value.assetId).toBe('talk:ldsgc/ldsgc202604/12');
      }
    });

    it('a conference of non-talks alone still answers one of them', async () => {
      const children = [child(11, 'Sustaining of General Authorities'), child(14, 'Church Auditing Department Report')];
      const r = await new LegacyLocalContentService({ repository: conference(children, []) }).getTalk('ldsgc/ldsgc202604');
      expect(r.value.assetId).toBe('talk:ldsgc/ldsgc202604/11');
    });
  });
});
