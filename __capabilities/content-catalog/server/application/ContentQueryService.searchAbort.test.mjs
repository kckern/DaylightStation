import { describe, expect, it, vi } from 'vitest';
import { ContentQueryService } from './ContentQueryService.mjs';
import { RegistryContentCatalogGateway } from '../adapters/RegistryContentCatalogGateway.mjs';
import { NodePromiseDeadline } from '#adapters/scheduling/NodePromiseDeadline.mjs';

/**
 * In 24 h the browser abandoned 25 of 26 search streams, yet every Plex
 * request they started ran to the end (one `/hubs/search` for 35 s), and only
 * 4 of the 26 searches logged their completion. A search stream now owns an
 * abort signal that reaches the adapter, a source past its deadline is
 * cancelled rather than merely raced, and the completion line is written in a
 * finally with what was still pending.
 */
function adapter(source, search) {
  return {
    source,
    search: vi.fn(search),
    getSearchCapabilities: () => ({ canonical: ['text'], specific: [] }),
    getQueryMappings: () => ({}),
  };
}

/** An adapter search that never answers unless aborted; records the signal it got. */
function hangingSearch(seen) {
  return (_query, options = {}) => new Promise((_, reject) => {
    seen.signal = options.signal;
    options.signal?.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
}

function serviceWith(adapters, { sourceTimeoutsMs = {}, adapterTimeoutMs = 3000 } = {}) {
  const logs = [];
  const logger = {
    info: vi.fn((evt, data) => logs.push({ level: 'info', evt, data })),
    warn: vi.fn((evt, data) => logs.push({ level: 'warn', evt, data })),
    error: vi.fn((evt, data) => logs.push({ level: 'error', evt, data })),
    debug: vi.fn(),
  };
  const registry = { resolveSource: () => adapters, get: (s) => adapters.find(a => a.source === s) };
  const service = new ContentQueryService({
    contentCatalog: new RegistryContentCatalogGateway({ registry }),
    deadline: new NodePromiseDeadline(),
    logger, adapterTimeoutMs, sourceTimeoutsMs,
  });
  return { service, logs, logger };
}

describe('searchStream cancels abandoned work', () => {
  it('aborting the stream aborts the adapter search it started', async () => {
    const seen = {};
    const { service, logs, logger } = serviceWith([
      adapter('plex', hangingSearch(seen)),
      adapter('files', async () => ({ items: [{ id: 'files:1', title: 'ge file' }] })),
    ]);
    const controller = new AbortController();
    const iterator = service.searchStream({ text: 'ge' }, { signal: controller.signal })[Symbol.asyncIterator]();
    expect((await iterator.next()).value.event).toBe('pending');
    expect((await iterator.next()).value.source).toBe('files');
    expect(seen.signal).toBeDefined();
    expect(seen.signal.aborted).toBe(false);

    controller.abort();
    expect(seen.signal.aborted).toBe(true);
    // The client is gone: the generator settles and returns without hanging.
    const parked = iterator.next();
    await iterator.return();
    await parked;

    const complete = logs.find(l => l.evt === 'content-query.searchStream.complete');
    expect(complete).toBeDefined();
    expect(complete.data.aborted).toBe(true);
    expect(complete.data.pending).toEqual(['plex']);
    expect(typeof complete.data.sourceTimings.files).toBe('number');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('a source past its deadline has its search aborted, not just abandoned', async () => {
    const seen = {};
    const { service, logs } = serviceWith([adapter('plex', hangingSearch(seen))], { adapterTimeoutMs: 20 });
    const events = [];
    for await (const event of service.searchStream({ text: 'ge' })) events.push(event);
    expect(seen.signal.aborted).toBe(true);
    expect(events.find(e => e.event === 'source_error')?.source).toBe('plex');
    const complete = logs.find(l => l.evt === 'content-query.searchStream.complete');
    expect(complete.data.aborted).toBeUndefined();
  });

  it('adapters that take no options still work', async () => {
    const { service } = serviceWith([adapter('files', async (query) => ({ items: [{ id: 'files:1', title: `${query.text} file` }] }))]);
    const events = [];
    for await (const event of service.searchStream({ text: 'ge' })) events.push(event);
    expect(events.find(e => e.event === 'results').items.map(i => i.id)).toEqual(['files:1']);
  });

  it('logs completion exactly once when the consumer stops early', async () => {
    const { service, logs } = serviceWith([
      adapter('files', async () => ({ items: [{ id: 'files:1', title: 'ge file' }] })),
    ]);
    for await (const event of service.searchStream({ text: 'ge' })) {
      if (event.event === 'pending') break;
    }
    expect(logs.filter(l => l.evt === 'content-query.searchStream.complete')).toHaveLength(1);
  });
});

describe('searchStream streams an adapter partial answer', () => {
  it('emits the partial batch with the source still pending, then the rest without repeats', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    const { service } = serviceWith([adapter('plex', async (_query, { onPartial } = {}) => {
      onPartial?.({ items: [{ id: 'plex:900', title: 'Gentle Christmas' }] });
      await gate;
      return { items: [{ id: 'plex:900', title: 'Gentle Christmas' }, { id: 'plex:1', title: 'Gentle Film' }] };
    })]);
    const iterator = service.searchStream({ text: 'gentle' })[Symbol.asyncIterator]();
    expect((await iterator.next()).value.event).toBe('pending');
    const partial = (await iterator.next()).value;
    expect(partial).toMatchObject({ event: 'results', source: 'plex', pending: ['plex'] });
    expect(partial.items.map(i => i.id)).toEqual(['plex:900']);
    release();
    const final = (await iterator.next()).value;
    expect(final).toMatchObject({ event: 'results', source: 'plex', pending: [] });
    expect(final.items.map(i => i.id)).toEqual(['plex:1']);
    expect((await iterator.next()).value.event).toBe('complete');
  });
});
