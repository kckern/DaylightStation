import { describe, it, expect } from 'vitest';
import { ShareRouter } from './ShareRouter.mjs';

const quiet = { info() {}, warn() {}, debug() {} };
const handler = (preview) => ({ kind: 'media', matches: (url) => url.startsWith('https://x.example/'), accept: () => ({}), preview });

describe('ShareRouter.preview', () => {
  it('answers what the handler describes', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => ({ kind: 'video', title: 'T' }))], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ kind: 'video', title: 'T' });
  });

  it('a handler that throws: castable, and never the handler kind', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => { throw new Error('boom'); })], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ castable: true });
  });

  it('a handler that describes nothing: castable, and never the handler kind', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => null)], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ castable: true });
  });

  it('no handler takes the link: null', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => null)], logger: quiet });
    expect(await router.preview('https://other.example/a')).toBeNull();
  });
});
