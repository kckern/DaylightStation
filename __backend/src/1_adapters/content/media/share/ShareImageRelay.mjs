/**
 * ShareImageRelay — fetch one image for the share thumbnail relay.
 *
 * Reference: __docs/reference/core/share.md
 */
import { isPrivateHost } from '../youtube/YouTubeSharedVideoSource.mjs';

const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 3000;
/** The hosts a stored thumbnail may come from; the configured Piped proxy host is added by the caller. */
export const SHARE_IMAGE_HOSTS = Object.freeze(['i.ytimg.com', 'ytimg.com', 'img.youtube.com']);

const hostAllowed = (hostname, hosts) => hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));

/**
 * One image from an allow-listed public https host, for the thumbnail relay: no
 * redirects (a redirect could lead inside the house), an image content type, and
 * a size cap enforced while reading (a body with no Content-Length is cut off at
 * the cap, never buffered whole). null for anything else. Only ever called with a
 * job's own stored URL.
 * @param {string} url
 * @param {{ allowHosts?: string[] }} [options] - hosts added to the ytimg ones
 * @returns {Promise<{ contentType: string, body: Buffer }|null>}
 */
export async function fetchShareImage(url, { allowHosts = [] } = {}) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return null; }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || isPrivateHost(host) || !hostAllowed(host, [...SHARE_IMAGE_HOSTS, ...allowHosts.map((h) => String(h).toLowerCase())])) return null;
  let reader = null;
  try {
    const res = await fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), headers: { Accept: 'image/*' } });
    if (!res?.ok || !res.body?.getReader) return null;
    const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(contentType)) return null;
    if (Number(res.headers.get('content-length')) > IMAGE_MAX_BYTES) return null;
    reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > IMAGE_MAX_BYTES) { await reader.cancel?.().catch(() => {}); return null; }
      chunks.push(Buffer.from(value));
    }
    return total === 0 ? null : { contentType, body: Buffer.concat(chunks) };
  } catch {
    try { await reader?.cancel?.(); } catch { /* already closed */ }
    return null;
  }
}

/**
 * Whether a ytimg still exists (HEAD, 1 s): `maxresdefault` is not made for every video, and a
 * missing one answers 404. true: it exists; false: a definite 404/410; null: could not tell (a
 * timeout, a network error, another status). Only ytimg hosts over https; anything else is false.
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<boolean|null>}
 */
export async function probeShareImage(url, { signal } = {}) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return false; }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || isPrivateHost(host) || !SHARE_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return false;
  try {
    const timeout = AbortSignal.timeout(1000);
    const res = await fetch(parsed, { method: 'HEAD', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    if (res?.ok) return /^image\//i.test(String(res.headers.get('content-type') || ''));
    return res?.status === 404 || res?.status === 410 ? false : null;
  } catch { return null; }
}
