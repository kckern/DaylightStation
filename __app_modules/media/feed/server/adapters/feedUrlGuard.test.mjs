// @vitest-environment daylight-dom
/**
 * feedUrlGuard — the SSRF boundary for `/feed/image`, `/feed/readable` and
 * `/feed/icon`, which fetch a CLIENT-SUPPLIED url from the server.
 *
 * Only the edges are faked: `dns.promises.lookup` (so a hostname can be made to
 * resolve anywhere, the shape every DNS-rebinding attack takes) and the global
 * `fetch` (a scripted remote that can redirect, stream, or oversize).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import dns from 'node:dns';
import { isBlockedIp, assertPublicHttpUrl, safeFetch } from './feedUrlGuard.mjs';

const PUBLIC_V4 = '93.184.216.34';

let lookup;
let fetchMock;

beforeEach(() => {
  lookup = vi.spyOn(dns.promises, 'lookup').mockImplementation(async () => [{ address: PUBLIC_V4, family: 4 }]);
  fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Make one hostname resolve to the given addresses; others stay public. */
function resolveHost(host, addresses) {
  lookup.mockImplementation(async (name) => {
    if (name === host) return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    return [{ address: PUBLIC_V4, family: 4 }];
  });
}

describe('isBlockedIp — IPv4 ranges', () => {
  it.each([
    ['0.0.0.0', 'this-network'],
    ['10.11.12.13', 'private 10/8'],
    ['10.255.255.255', 'private 10/8 top'],
    ['127.0.0.1', 'loopback'],
    ['127.255.0.9', 'loopback /8'],
    ['169.254.169.254', 'cloud metadata'],
    ['172.16.0.1', 'private 172.16/12 bottom'],
    ['172.31.255.255', 'private 172.16/12 top'],
    ['192.168.1.1', 'private 192.168/16'],
    ['100.64.0.1', 'CGNAT'],
    ['100.127.255.255', 'CGNAT top'],
    ['192.0.0.8', 'IETF protocol'],
    ['192.0.2.10', 'TEST-NET-1'],
    ['198.18.0.1', 'benchmarking'],
    ['198.19.255.255', 'benchmarking top'],
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'broadcast'],
  ])('blocks %s (%s)', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each([
    ['8.8.8.8'],
    [PUBLIC_V4],
    ['172.15.255.255'], // just below 172.16/12
    ['172.32.0.0'],     // just above 172.16/12
    ['100.63.255.255'], // just below CGNAT
    ['100.128.0.0'],    // just above CGNAT
    ['11.0.0.0'],
    ['198.20.0.0'],
    ['239.255.255.255'],
  ])('allows public %s, including the addresses that border a blocked range', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });

  it('treats anything that is not an IP literal as unsafe', () => {
    expect(isBlockedIp('localhost')).toBe(true);
    expect(isBlockedIp('')).toBe(true);
    expect(isBlockedIp('0x7f000001')).toBe(true);
  });
});

describe('isBlockedIp — IPv6', () => {
  it.each([
    ['::1', 'loopback'],
    ['::', 'unspecified'],
    ['fc00::1', 'unique-local fc'],
    ['fdff:ffff::1', 'unique-local fd'],
    ['fe80::1', 'link-local'],
    ['febf::1', 'link-local top'],
    ['fe80::1%eth0', 'link-local with zone id'],
    ['::ffff:127.0.0.1', 'v4-mapped loopback, dotted'],
    ['::ffff:7f00:1', 'v4-mapped loopback, hex'],
    ['::ffff:a9fe:a9fe', 'v4-mapped metadata, hex'],
    ['::ffff:10.11.12.13', 'v4-mapped private'],
    ['0:0:0:0:0:0:0:1', 'loopback, uncompressed'],
    ['0000:0000:0000:0000:0000:0000:0000:0001', 'loopback, zero-padded'],
    ['0:0:0:0:0:ffff:7f00:1', 'v4-mapped loopback, uncompressed'],
    ['0:0:0:0:0:FFFF:a9fe:a9fe', 'v4-mapped metadata, uncompressed upper-case'],
    ['::127.0.0.1', 'v4-compatible loopback (deprecated ::/96)'],
    ['::7f00:1', 'v4-compatible loopback, hex'],
  ])('blocks %s (%s)', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each([
    ['2606:4700:4700::1111'],
    ['2001:4860:4860::8888'],
    ['::ffff:8.8.8.8'],
    ['fec0::1'], // just above fe80::/10
    ['fbff::1'], // just below fc00::/7
  ])('allows public %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
});

describe('assertPublicHttpUrl — schemes and credentials', () => {
  it.each([
    'file:///etc/passwd',
    'gopher://example.com:70/_GET',
    'ftp://example.com/x',
    'data:text/html,<script>1</script>',
    'javascript:alert(1)',
    'dict://example.com:11211/stat',
    'ws://example.com/',
  ])('refuses %s', async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toThrow(/Blocked protocol/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    'http://user:pass@example.com/',
    'http://user@example.com/',
    'https://:secret@example.com/',
    // The classic confusion: the real host is after the @.
    'http://example.com@127.0.0.1/',
  ])('refuses embedded credentials in %s', async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toThrow(/credentials/);
  });

  it('refuses a malformed url', async () => {
    await expect(assertPublicHttpUrl('not a url')).rejects.toThrow(/Invalid URL/);
    await expect(assertPublicHttpUrl(undefined)).rejects.toThrow(/Invalid URL/);
  });

  it('accepts a public https url and returns its normalized href', async () => {
    await expect(assertPublicHttpUrl('HTTPS://Example.COM/a b')).resolves.toBe('https://example.com/a%20b');
  });
});

describe('assertPublicHttpUrl — IP literals in every encoding', () => {
  it.each([
    ['http://127.0.0.1/', 'dotted loopback'],
    ['http://2130706433/', 'decimal loopback'],
    ['http://0x7f000001/', 'hex loopback'],
    ['http://0177.0.0.1/', 'octal loopback'],
    ['http://0x7f.1/', 'mixed short form'],
    ['http://127.1/', 'short form'],
    ['http://0/', 'zero'],
    ['http://0.0.0.0:8080/', 'this-network'],
    ['http://169.254.169.254/latest/meta-data/', 'metadata'],
    ['http://2852039166/', 'decimal metadata'],
    ['http://012.0.0.1/', 'octal 10/8'],
    ['http://0xc0a80001/', 'hex 192.168.0.1'],
    ['http://[::1]/', 'v6 loopback'],
    ['http://[::]/', 'v6 unspecified'],
    ['http://[0:0:0:0:0:0:0:1]/', 'v6 loopback uncompressed'],
    ['http://[::ffff:127.0.0.1]/', 'v4-mapped loopback'],
    ['http://[::ffff:169.254.169.254]/', 'v4-mapped metadata'],
    ['http://[fd00::1]/', 'unique-local'],
    ['http://[fe80::1]/', 'link-local'],
    ['http://[::127.0.0.1]/', 'v4-compatible loopback'],
  ])('blocks %s (%s) without a DNS lookup', async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toThrow(/Blocked address/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('allows a public IP literal without a DNS lookup', async () => {
    await expect(assertPublicHttpUrl('http://8.8.8.8/x')).resolves.toBe('http://8.8.8.8/x');
    await expect(assertPublicHttpUrl('http://[2606:4700:4700::1111]/')).resolves.toBe('http://[2606:4700:4700::1111]/');
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('assertPublicHttpUrl — hostnames (DNS-rebinding shapes)', () => {
  it('blocks a hostname that resolves to loopback', async () => {
    resolveHost('localhost', ['127.0.0.1']);
    await expect(assertPublicHttpUrl('http://localhost:32400/')).rejects.toThrow(/Blocked address.*127\.0\.0\.1/);
  });

  it('blocks a wildcard-DNS name that encodes a private address', async () => {
    resolveHost('10.9.8.7.nip.io', ['10.9.8.7']);
    await expect(assertPublicHttpUrl('http://10.9.8.7.nip.io/')).rejects.toThrow(/Blocked address/);
  });

  it('blocks when ANY resolved address is private, even if the first is public', async () => {
    // A rebinding record set: one public answer to pass a naive check, one internal.
    resolveHost('rebind.example', [PUBLIC_V4, '192.168.1.10']);
    await expect(assertPublicHttpUrl('http://rebind.example/')).rejects.toThrow(/192\.168\.1\.10/);
  });

  it('blocks a name that resolves to a v4-mapped or link-local v6 address', async () => {
    resolveHost('mapped.example', ['::ffff:7f00:1']);
    await expect(assertPublicHttpUrl('http://mapped.example/')).rejects.toThrow(/Blocked address/);
    resolveHost('ll.example', ['fe80::abcd']);
    await expect(assertPublicHttpUrl('http://ll.example/')).rejects.toThrow(/Blocked address/);
  });

  it('blocks a name that resolves to the metadata endpoint', async () => {
    resolveHost('metadata.google.internal', ['169.254.169.254']);
    await expect(assertPublicHttpUrl('http://metadata.google.internal/')).rejects.toThrow(/Blocked address/);
  });

  it('looks the name up with all: true, so every record is checked', async () => {
    await assertPublicHttpUrl('https://news.example/');
    expect(lookup).toHaveBeenCalledWith('news.example', { all: true });
  });

  it('fails closed when DNS fails or returns nothing', async () => {
    lookup.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    await expect(assertPublicHttpUrl('http://nope.example/')).rejects.toThrow(/DNS resolution failed/);
    lookup.mockResolvedValueOnce([]);
    await expect(assertPublicHttpUrl('http://empty.example/')).rejects.toThrow(/No addresses/);
  });

  it('allows a name whose every address is public', async () => {
    resolveHost('cdn.example', [PUBLIC_V4, '2606:4700:4700::1111']);
    await expect(assertPublicHttpUrl('https://cdn.example/img.png')).resolves.toBe('https://cdn.example/img.png');
  });
});

describe('safeFetch', () => {
  it('refuses a blocked target before any request leaves the server', async () => {
    await expect(safeFetch('http://127.0.0.1:8123/api/states')).rejects.toThrow(/Blocked address/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('follows redirects manually and never lets fetch follow them itself', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/next' } }))
      .mockResolvedValueOnce(new Response('done', { status: 200, headers: { 'content-type': 'text/plain' } }));
    const res = await safeFetch('https://a.example/start', { responseType: 'text' });
    expect(res).toMatchObject({ status: 200, ok: true, data: 'done' });
    expect(res.headers['content-type']).toBe('text/plain');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['https://a.example/start', 'https://a.example/next']);
    for (const [, init] of fetchMock.mock.calls) expect(init.redirect).toBe('manual');
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/', /Blocked address/],
    ['http://[::1]:3111/', /Blocked address/],
    ['http://2130706433/', /Blocked address/],
    ['file:///etc/passwd', /Blocked protocol/],
    ['gopher://127.0.0.1:6379/_FLUSHALL', /Blocked protocol/],
    ['http://admin:pw@a.example/', /credentials/],
  ])('re-validates a redirect hop to %s and refuses it', async (location, error) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 301, headers: { location } }));
    await expect(safeFetch('https://a.example/')).rejects.toThrow(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('re-resolves a redirect to a hostname, and refuses one that resolves inside', async () => {
    resolveHost('internal.example', ['10.1.2.3']);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: 'http://internal.example/' } }));
    await expect(safeFetch('https://a.example/')).rejects.toThrow(/10\.1\.2\.3/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops after maxRedirects hops', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { location: '/again' } }));
    await expect(safeFetch('https://a.example/', { maxRedirects: 2 })).rejects.toThrow(/Too many redirects/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('treats a 3xx with no Location as the final response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not modified', { status: 304 }));
    const res = await safeFetch('https://a.example/');
    expect(res.status).toBe(304);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns a Buffer by default and passes request headers through', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const res = await safeFetch('https://a.example/i.png', { headers: { 'user-agent': 'feed' } });
    expect(Buffer.isBuffer(res.data)).toBe(true);
    expect([...res.data]).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'user-agent': 'feed' });
  });

  it('reports a non-2xx answer as not ok rather than throwing', async () => {
    fetchMock.mockResolvedValueOnce(new Response('gone', { status: 404 }));
    await expect(safeFetch('https://a.example/', { responseType: 'text' })).resolves.toMatchObject({ status: 404, ok: false, data: 'gone' });
  });

  it('aborts a streamed body that exceeds maxBytes', async () => {
    let pulls = 0;
    const body = new ReadableStream({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(400));
        if (pulls > 100) controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
    await expect(safeFetch('https://a.example/huge', { maxBytes: 1000 })).rejects.toThrow(/exceeded maxBytes/);
    expect(pulls).toBeLessThan(10);
  });

  it('accepts a body exactly at maxBytes', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(1000), { status: 200 }));
    const res = await safeFetch('https://a.example/', { maxBytes: 1000 });
    expect(res.data.length).toBe(1000);
  });

  it('aborts a request that outlives timeoutMs', async () => {
    fetchMock.mockImplementationOnce((url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    await expect(safeFetch('https://slow.example/', { timeoutMs: 20 })).rejects.toThrow(/aborted/);
  });
});
