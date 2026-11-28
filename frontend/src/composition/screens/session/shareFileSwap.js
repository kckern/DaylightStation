/**
 * The screen's side of swapping a quickstart share from its stream to the file: re-adopt the SAME item
 * at its position through the session source's own `adopt` (the primitive a quality change uses). That
 * goes through `/play`, which answers `/api/v1/share/jobs/<id>/media` once the job's file is ready: a
 * fresh mount of the file, from the position, WITHOUT the media-resilience recovery (no ledger entry,
 * no recovering overlay, no debug trail) and with the viewer's play state kept (paused stays paused).
 *
 * Reference: __docs/reference/core/share.md (Quickstart)
 */
const operationId = () => `share-file-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;

/**
 * @param {{ source: object, jobId: string }} args
 * @returns {{ swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: number, paused: boolean }
 *   | { swapped: false, retry: boolean, reason: string }}
 */
export function swapShareToFile({ source, jobId }) {
  const current = source?.capture?.()?.snapshot ?? source?.getSnapshot?.() ?? null;
  if (!current?.currentItem || current.currentItem.contentId !== `share:${jobId}`) return { swapped: false, retry: false, reason: 'not-on-share' };
  if (typeof source?.adopt !== 'function') return { swapped: false, retry: false, reason: 'unsupported' };
  const paused = current.state === 'paused';
  // Seeking, loading, buffering, ended: after it settles. An unreadable position is never a swap to 0.
  if (current.state !== 'playing' && !paused) return { swapped: false, retry: true, reason: String(current.state ?? 'unknown') };
  const position = Number(current.position);
  if (!Number.isFinite(position) || position < 0) return { swapped: false, retry: true, reason: 'position-unknown' };
  const result = source.adopt(current, { operationId: operationId(), reason: 'share-file-ready', autoplay: !paused });
  // Any answer but a plain success is tried again, bounded by the caller.
  if (!result || result.ok !== true) return { swapped: false, retry: true, reason: String(result?.code ?? 'adopt-refused') };
  return { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position, paused };
}
