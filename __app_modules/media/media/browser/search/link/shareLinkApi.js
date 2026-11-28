// The share routes Media's search uses for a pasted link (share.md).
// Through daylightApiResponse, not DaylightAPI: DaylightAPI logs a failed
// request's path, and the preview's path carries the link in its query.
import { daylightApiResponse } from "../../../../../../frontend/src/lib/api.mjs";

/** What the link is, or null (404 no_handler, 400, any failure). Throws AbortError when aborted. */
export async function fetchLinkPreview(url, { signal, fetcher } = {}) {
  const res = await daylightApiResponse(`api/v1/share/preview?url=${encodeURIComponent(url)}`, { signal, withContentType: false }, fetcher);
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** `{ defaultTarget, targets: [{ id, label, device }] }`, or null. */
export async function fetchShareTargets({ signal, fetcher } = {}) {
  const res = await daylightApiResponse('api/v1/share/targets', { signal, withContentType: false }, fetcher);
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/**
 * Play the link on one share target, as a share: `POST /api/v1/share/link`.
 * @returns {Promise<{ ok: true, jobId: string } | { ok: false, status: number, error: string|null }>}
 */
export async function playLinkOn(url, target, { from = null, fetcher } = {}) {
  const res = await daylightApiResponse('api/v1/share/link', {
    method: 'POST',
    data: { url, target, ...(from ? { from } : {}) },
  }, fetcher);
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, status: res.status, error: body?.error ?? null };
  return { ok: true, jobId: body?.jobId ?? null };
}
