// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAgentRuntime } from "./runtime.js";
import { getOrCreateThreadId } from "./runtime.js";

describe('createAgentRuntime', () => {
  it('returns an object with run and runStream methods', () => {
    const runtime = createAgentRuntime('health-coach');
    expect(typeof runtime.run).toBe('function');
    expect(typeof runtime.runStream).toBe('function');
  });

  it('returns distinct runtimes for distinct agentIds', () => {
    const a = createAgentRuntime('health-coach');
    const b = createAgentRuntime('lifeplan-guide');
    expect(a).not.toBe(b);
  });
});

describe('createAgentRuntime("health-coach").run', () => {
  let originalFetch;
  beforeEach(() => { originalFetch = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('posts input + attachments to /api/v1/agents/health-coach/run', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = { url, headers: opts.headers, body: JSON.parse(opts.body) };
      return { ok: true, json: async () => ({ output: 'ok response', toolCalls: [] }) };
    });

    const runtime = createAgentRuntime('health-coach');
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'How are you?' }] }];
    const attachments = [{ type: 'period', value: { rolling: 'last_30d' }, label: 'Last 30 days' }];
    const result = await runtime.run({ messages, userId: 'kc', attachments });

    expect(captured.url).toBe(`${location.origin}/api/v1/agents/health-coach/run`);
    expect(captured.headers['X-Daylight-Device']).toBeTruthy();
    expect(captured.body.input).toBe('How are you?');
    expect(captured.body.context.userId).toBe('kc');
    expect(captured.body.context.attachments).toEqual(attachments);
    expect(result.content[0].text).toBe('ok response');
  });

  it('builds the URL from agentId param', async () => {
    let capturedUrl;
    globalThis.fetch = vi.fn(async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ output: '', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('lifeplan-guide');
    await runtime.run({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'default',
    });
    expect(capturedUrl).toBe(`${location.origin}/api/v1/agents/lifeplan-guide/run`);
  });

  it('returns assistant message with toolCalls in metadata', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        output: 'with tools',
        toolCalls: [{ name: 'aggregate_metric', args: { metric: 'weight_lbs' }, result: { value: 197.5 } }],
      }),
    }));
    const runtime = createAgentRuntime('health-coach');
    const result = await runtime.run({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'kc',
    });
    expect(result.metadata?.toolCalls?.[0]?.name).toBe('aggregate_metric');
  });

  it('throws on non-2xx response', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, statusText: 'Server Error' }));
    const runtime = createAgentRuntime('health-coach');
    await expect(runtime.run({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'kc',
    })).rejects.toThrow(/500/);
  });
});

describe('createAgentRuntime(...).runStream (async generator)', () => {
  let originalFetch;
  beforeEach(() => { originalFetch = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = originalFetch; });

  function readableStreamFrom(strings) {
    return new ReadableStream({
      async start(controller) {
        for (const s of strings) controller.enqueue(new TextEncoder().encode(s));
        controller.close();
      },
    });
  }

  it('hits /api/v1/agents/{agentId}/run-stream', async () => {
    let capturedUrl;
    globalThis.fetch = vi.fn(async (url) => {
      capturedUrl = url;
      return { ok: true, body: readableStreamFrom(['data: {"type":"finish"}\n\ndata: {"type":"done"}\n\n']) };
    });
    const runtime = createAgentRuntime('lifeplan-guide');
    for await (const _chunk of runtime.runStream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'default',
    })) { /* drain */ }
    expect(capturedUrl).toBe(`${location.origin}/api/v1/agents/lifeplan-guide/run-stream`);
  });

  it('yields incremental message updates as text-deltas arrive', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      body: readableStreamFrom([
        'data: {"type":"text-delta","text":"Hi "}\n\n',
        'data: {"type":"text-delta","text":"there"}\n\n',
        'data: {"type":"finish"}\n\ndata: {"type":"done"}\n\n',
      ]),
    }));

    const runtime = createAgentRuntime('health-coach');
    const updates = [];
    for await (const u of runtime.runStream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'kc',
    })) {
      updates.push(u);
    }
    expect(updates.length).toBeGreaterThanOrEqual(2);
    const lastText = updates.at(-1).content.find(p => p.type === 'text').text;
    expect(lastText).toBe('Hi there');
  });

  it('threads attachments through to the request body', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, body: readableStreamFrom(['data: {"type":"finish"}\n\ndata: {"type":"done"}\n\n']) };
    });

    const attachments = [{ type: 'period', value: { rolling: 'last_30d' }, label: 'Last 30 days' }];
    const runtime = createAgentRuntime('health-coach');
    for await (const _chunk of runtime.runStream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      userId: 'kc',
      attachments,
    })) { /* drain */ }
    expect(captured.context.attachments).toEqual(attachments);
  });

  it('throws when SSE error event arrives', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      body: readableStreamFrom(['data: {"type":"error","message":"boom"}\n\n']),
    }));

    const runtime = createAgentRuntime('health-coach');
    await expect((async () => {
      for await (const _chunk of runtime.runStream({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
        userId: 'kc',
      })) { /* drain */ }
    })()).rejects.toThrow(/boom/);
  });
});

describe('createAgentRuntime("health-coach").run — messages forwarding', () => {
  let originalFetch;
  beforeEach(() => { originalFetch = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('ships full messages array (capped at 20) along with input', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    const messages = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'last' },
    ];
    await runtime.run({ messages, userId: 'user_1' });
    expect(captured.messages).toHaveLength(3);
    expect(captured.messages[0]).toEqual({ role: 'user', content: 'first' });
    expect(captured.messages[2]).toEqual({ role: 'user', content: 'last' });
    expect(captured.input).toBe('last');
  });

  it('caps shipped messages to last 20', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    const messages = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `m${i}`,
    }));
    await runtime.run({ messages, userId: 'user_1' });
    expect(captured.messages).toHaveLength(20);
    expect(captured.messages[0].content).toBe('m10');
    expect(captured.messages[19].content).toBe('m29');
  });

  it('flattens content arrays (assistant-ui shape) to plain strings', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }, { type: 'text', text: '!' }] },
    ];
    await runtime.run({ messages, userId: 'user_1' });
    expect(captured.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello!' },
    ]);
  });

  it('drops messages with no extractable text', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    const messages = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: [{ type: 'image', url: '/foo.png' }] },  // no text part
      { role: 'user', content: 'b' },
    ];
    await runtime.run({ messages, userId: 'user_1' });
    expect(captured.messages).toEqual([
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
    ]);
  });

  it('drops messages with invalid roles', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    const messages = [
      { role: 'user', content: 'a' },
      { role: 'frog', content: 'b' },
      { role: 'assistant', content: 'c' },
    ];
    await runtime.run({ messages, userId: 'user_1' });
    expect(captured.messages).toEqual([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'c' },
    ]);
  });
});

describe('createAgentRuntime — threadId', () => {
  let originalFetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    // `localStorage` is an accessor with no setter on the DOM environment's
    // window, so assigning to it throws "Cannot set property localStorage of
    // #<GlobalWindow> which has only a getter" — which failed this whole block
    // in beforeEach, before any assertion ran. vi.stubGlobal defines the
    // property instead of assigning to it.
    const store = {};
    vi.stubGlobal('localStorage', {
      _store: store,
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem(k, v) { store[k] = String(v); },
      removeItem(k) { delete store[k]; },
      clear() { for (const k of Object.keys(store)) delete store[k]; },
    });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
  });

  it('ships a threadId in the request body', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    await runtime.run({ messages: [{ role: 'user', content: 'hi' }], userId: 'user_1' });
    expect(typeof captured.threadId).toBe('string');
    expect(captured.threadId).toMatch(/^t-/);
  });

  it('reuses the same threadId across calls for same agent + user', async () => {
    const captured = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    await runtime.run({ messages: [{ role: 'user', content: 'a' }], userId: 'user_1' });
    await runtime.run({ messages: [{ role: 'user', content: 'b' }], userId: 'user_1' });
    expect(captured[0].threadId).toBe(captured[1].threadId);
  });

  it('uses different threadIds for different agentIds (same user)', async () => {
    const captured = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const a = createAgentRuntime('health-coach');
    const b = createAgentRuntime('lifeplan-guide');
    await a.run({ messages: [{ role: 'user', content: 'x' }], userId: 'user_1' });
    await b.run({ messages: [{ role: 'user', content: 'y' }], userId: 'user_1' });
    expect(captured[0].threadId).not.toBe(captured[1].threadId);
  });

  it('uses different threadIds for different users (same agent)', async () => {
    const captured = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    await runtime.run({ messages: [{ role: 'user', content: 'x' }], userId: 'alice' });
    await runtime.run({ messages: [{ role: 'user', content: 'y' }], userId: 'bob' });
    expect(captured[0].threadId).not.toBe(captured[1].threadId);
  });

  it('omits threadId when userId is missing', async () => {
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    await runtime.run({ messages: [{ role: 'user', content: 'hi' }] });
    // userId is undefined → no threadId can be created
    expect(captured.threadId).toBeNull();
  });

  it('falls back to null threadId when localStorage is unavailable', async () => {
    globalThis.localStorage = undefined;
    let captured;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
    });
    const runtime = createAgentRuntime('health-coach');
    await runtime.run({ messages: [{ role: 'user', content: 'hi' }], userId: 'user_1' });
    expect(captured.threadId).toBeNull();
  });

  it('runStream ships the same threadId as run', async () => {
    const captured = [];
    let callCount = 0;
    globalThis.fetch = vi.fn(async (url, opts) => {
      captured.push(JSON.parse(opts.body));
      callCount++;
      if (callCount === 1) {
        // First call is run() — needs json()
        return { ok: true, status: 200, json: async () => ({ output: 'ok', toolCalls: [] }) };
      }
      // Second call is runStream() — needs a readable stream body
      return {
        ok: true, status: 200,
        body: new ReadableStream({ start(controller) { controller.close(); } }),
      };
    });
    const runtime = createAgentRuntime('health-coach');
    // Ship one run() to seed the localStorage threadId
    await runtime.run({ messages: [{ role: 'user', content: 'a' }], userId: 'user_1' });
    // Now stream
    const iter = runtime.runStream({ messages: [{ role: 'user', content: 'b' }], userId: 'user_1' });
    for await (const _chunk of iter) break;
    expect(captured[0].threadId).toBeDefined();
    expect(captured[1].threadId).toBe(captured[0].threadId);
  });
});

describe('threadId helpers exported from runtime', () => {
  // runtime.js exports getOrCreateThreadId at line 28 and uses it on both the run
  // and runStream paths, so its absence is a real regression rather than an
  // acceptable variation. The previous `if (typeof … !== 'function') return`
  // turned that regression into a silent pass.
  it('getOrCreateThreadId is exported and returns stable id', () => {
    expect(typeof getOrCreateThreadId).toBe('function');

    const store = {};
    vi.stubGlobal('localStorage', {
      getItem(k) { return store[k] ?? null; },
      setItem(k, v) { store[k] = v; },
      removeItem(k) { delete store[k]; },
    });
    try {
      expect(getOrCreateThreadId('agent', 'user')).toBe(getOrCreateThreadId('agent', 'user'));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
