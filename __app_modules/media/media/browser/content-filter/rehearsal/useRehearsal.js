// The film's filtered parts for the Media remote's TV rehearsal: one read of
// the review per film (and on reload — never a poll), the parts this browser
// has watched through ("checked", per film in localStorage), and the grown-up's
// timing flag and its undo. Rules live in rehearsalModel.mjs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { daylightApiResponse } from '../../../../../../frontend/src/lib/api.mjs';
import { createAppLogger } from '../../../../../../frontend/src/lib/ui/createAppLogger.js';
import { rehearsalRows } from './rehearsalModel.mjs';

const log = createAppLogger('media').child('cf-rehearsal');
export const rehearsalLog = log;

const bareKey = (contentId) => (typeof contentId === 'string' ? contentId.replace(/^plex:/, '') : null);
const storageKey = (rk) => `media.cf-rehearsal.${rk}`;

function readChecked(rk) {
  if (!rk) return new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(rk)) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function writeChecked(rk, set) {
  if (!rk) return;
  try { localStorage.setItem(storageKey(rk), JSON.stringify([...set])); } catch { /* a convenience only */ }
}

async function readBody(res) {
  try { return await res.json(); } catch { return null; }
}

/** A failed write: `status` and the server's sentence (`error`). */
export class FlagError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function useRehearsal({ contentId, deviceId }) {
  const rk = bareKey(contentId);
  const [review, setReview] = useState(null);
  const [status, setStatus] = useState('loading');
  const [checked, setChecked] = useState(() => readChecked(rk));
  const [nonce, setNonce] = useState(0);
  const priorVerdicts = useRef(new Map());

  // Another film: nothing of the last one's list may show (or be flagged) while this one's is read.
  useEffect(() => {
    setChecked(readChecked(rk));
    priorVerdicts.current = new Map();
    setReview(null);
    setStatus('loading');
  }, [rk]);

  useEffect(() => {
    if (!rk) return undefined;
    let live = true;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    setStatus('loading');
    (async () => {
      try {
        const res = await daylightApiResponse(`/api/v1/content-filter/${encodeURIComponent(rk)}/review`, { signal: ctl?.signal });
        const body = await readBody(res);
        if (!live) return;
        if (!res.ok || !body) {
          setStatus('failed');
          log.warn('content_filter.rehearsal.load-failed', { rk, deviceId, status: res.status });
          return;
        }
        setReview(body);
        setStatus('ready');
        log.info('content_filter.rehearsal.opened', { rk, deviceId, rows: rehearsalRows(body).length });
      } catch (e) {
        if (!live || e?.name === 'AbortError') return;
        setStatus('failed');
        log.warn('content_filter.rehearsal.load-failed', { rk, deviceId, error: e?.message });
      }
    })();
    return () => { live = false; ctl?.abort(); };
  // deviceId is a log field only: a new screen on the same film does not re-read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rk, nonce]);

  const rows = useMemo(() => rehearsalRows(review), [review]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const markChecked = useCallback((id) => {
    setChecked((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev).add(id);
      writeChecked(rk, next);
      log.debug('content_filter.rehearsal.checked', { rk, rowId: id, deviceId });
      return next;
    });
  }, [rk, deviceId]);

  const startOver = useCallback(() => {
    const next = new Set();
    writeChecked(rk, next);
    setChecked(next);
  }, [rk]);

  const patchRow = useCallback((rowId, verdict) => {
    setReview((prev) => (prev ? { ...prev, rows: (prev.rows || []).map((r) => (r.id === rowId ? { ...r, verdict } : r)) } : prev));
  }, []);

  const write = useCallback(async (path, init, row) => {
    let res;
    try { res = await daylightApiResponse(path, init); }
    catch (e) {
      log.warn('content_filter.rehearsal.flag-failed', { status: 0, error: e?.message, rowId: row.id });
      throw new FlagError(0, 'The TV list could not be reached. Try again.');
    }
    const body = await readBody(res);
    if (!res.ok) {
      let error = body?.error || 'The flag was not saved. Try again.';
      if (res.status === 409 && /^This part moved\./.test(error)) error = 'This part changed since the list was read — reload the list.';
      log.warn('content_filter.rehearsal.flag-failed', { status: res.status, error, rowId: row.id });
      throw new FlagError(res.status, error);
    }
    return body;
  }, []);

  const flag = useCallback(async (row) => {
    const body = await write(`/api/v1/content-filter/${encodeURIComponent(rk)}/review/${encodeURIComponent(row.id)}`, {
      method: 'PUT',
      data: { span: [row.in, row.out], verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId },
    }, row);
    priorVerdicts.current.set(row.id, row.verdict ?? null);
    const mark = body?.mark || {};
    patchRow(row.id, { ...mark, verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId });
    log.info('content_filter.rehearsal.flagged', { rowId: row.id, deviceId });
  }, [rk, deviceId, write, patchRow]);

  const unflag = useCallback(async (row) => {
    await write(`/api/v1/content-filter/${encodeURIComponent(rk)}/review/${encodeURIComponent(row.id)}?source=rehearsal`, { method: 'DELETE' }, row);
    // The server puts back the mark the flag replaced; this browser knows it only when it
    // flagged here. A flag from an earlier visit is read back instead.
    if (priorVerdicts.current.has(row.id)) {
      patchRow(row.id, priorVerdicts.current.get(row.id));
      priorVerdicts.current.delete(row.id);
    } else {
      setNonce((n) => n + 1);
    }
    log.info('content_filter.rehearsal.unflagged', { rowId: row.id, deviceId });
  }, [rk, deviceId, write, patchRow]);

  return { review, rows, status, reload, checked, markChecked, startOver, flag, unflag };
}

export default useRehearsal;
