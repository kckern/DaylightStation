import { describe, it, expect, vi } from 'vitest';
import { createTextApi } from './api-context.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), sampled: vi.fn() });

describe('createTextApi without a household path', () => {
  const talk = {
    id: 'talk:ldsgc/c/1', title: 'T', mediaUrl: '/m.mp4',
    metadata: { speaker: 'By Elder A', content: ['First.', 'Second.'] },
  };
  const contentCatalog = { resolve: () => ({ adapter: {}, localId: 'x' }), getItem: async () => talk };

  it('says once at composition that anchors cannot be kept', () => {
    const log = logger();
    createTextApi({ contentCatalog, configService: undefined, dataPath: null, logger: log });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('text.anchor.store-unavailable', { reason: 'no household path' });
  });

  it('reads the text with estimated timing and no warning per read', async () => {
    const log = logger();
    const { textService } = createTextApi({ contentCatalog, configService: undefined, dataPath: null, logger: log });
    log.warn.mockClear();
    for (let i = 0; i < 3; i += 1) {
      const out = await textService.item('talk', 'ldsgc/c/1');
      expect(out.kind).toBe('ok');
      expect(out.text.timing.source).toBe('estimated');
    }
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('answers failed for an anchor post, logged once by TextService', async () => {
    const log = logger();
    const { textService } = createTextApi({ contentCatalog, configService: {}, dataPath: null, logger: log });
    log.warn.mockClear();
    const got = await textService.item('talk', 'ldsgc/c/1');
    const out = await textService.anchor('talk', 'ldsgc/c/1', { block: 0, positionMs: 100, rev: got.text.rev });
    expect(out).toEqual({ kind: 'failed' });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('text.anchor.failed', expect.objectContaining({ error: expect.stringMatching(/no household/) }));
  });
});

describe('createTextApi with a household path', () => {
  it('keeps anchors in the household tree and says nothing at composition', () => {
    const log = logger();
    const configService = { getHouseholdPath: (rel) => `/nonexistent-household/${rel}` };
    const { textService } = createTextApi({ contentCatalog: { resolve() {}, getItem() {} }, configService, dataPath: null, logger: log });
    expect(textService).toBeTruthy();
    expect(log.warn).not.toHaveBeenCalled();
  });
});
