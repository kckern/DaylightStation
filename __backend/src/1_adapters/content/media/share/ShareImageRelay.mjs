/**
 * ShareImageRelay — fetch one image for the share thumbnail relay.
 *
 * Reference: __docs/reference/core/share.md
 */
import { isPrivateHost } from '../youtube/YouTubeSharedVideoSource.mjs';

const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 3000;

/**
 * One image from a public https host, for the thumbnail relay: no redirects (a
 * redirect could lead inside the house), an image content type, a size cap.
 * null for anything else. Only ever called with a job's own stored URL.
 * @param {string} url
 * @returns {Promise<{ contentType: string, body: Buffer }|null>}
 */
export async function fetchShareImage(url) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return null; }
  if (parsed.protocol !== 'https:' || isPrivateHost(parsed.hostname)) return null;
  try {
    const res = await fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), headers: { Accept: 'image/*' } });
    if (!res?.ok) return null;
    const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(contentType)) return null;
    if (Number(res.headers.get('content-length')) > IMAGE_MAX_BYTES) return null;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > IMAGE_MAX_BYTES) return null;
    return { contentType, body: Buffer.from(bytes) };
  } catch { return null; }
}
