#!/usr/bin/env node
/**
 * Read-only check that a screen is ready for a content-filter TV rehearsal.
 *   node cli/content-filter-rehearsal-check.cli.mjs --screen <deviceId> [--app <baseUrl>]
 * Only GETs. Exit 0 when no check FAILs, else 1.
 */
import { pathToFileURL } from 'node:url';
import { copyState } from '../__app_modules/media/media/browser/content-filter/rehearsal/rehearsalModel.mjs';

const bare = (id) => (typeof id === 'string' ? id.replace(/^plex:/, '') : id);
const MANUAL_DETAIL = 'sign in on the phone, flag one part, see it as Flagged on TV in Admin, undo it — runbook §2';

export async function checkRehearsal({ screen, fetchJson, base = 'the app' }) {
  const checks = [];
  const add = (name, verdict, detail) => { checks.push({ name, verdict, detail }); return verdict !== 'FAIL'; };
  const finish = () => ({ checks, ok: !checks.some((c) => c.verdict === 'FAIL') });

  const s = await fetchJson(`/api/v1/device/${encodeURIComponent(screen)}/session`);
  if (!s || s.status === 0) {
    add('session', 'FAIL', `app unreachable at ${base}`);
    return finish();
  }
  if (s.status === 503) {
    add('session', 'FAIL', `${screen} is offline`);
    return finish();
  }
  const snap = s?.status === 200 ? (s.body?.snapshot ?? s.body) : null;
  const cur = snap?.currentItem;
  if (!cur?.contentId) {
    add('session', 'FAIL', `${screen} has no live session (nothing playing?)`);
    return finish();
  }
  add('session', 'PASS', `${cur.contentId} ${cur.title ?? ''}`.trim());

  const filter = snap.filter;
  if (!filter || filter.contentId == null) {
    add('filter-reported', 'FAIL', 'screen does not report filter state — is it on the new bundle? reload it');
    return finish();
  }
  if (bare(filter.contentId) !== bare(cur.contentId)) {
    add('filter-reported', 'FAIL', `screen reports filter for ${filter.contentId} but is playing ${cur.contentId}`);
    return finish();
  }
  add('filter-reported', 'PASS', [`on=${filter.on}`, ...['profile', 'level', 'part'].filter((k) => filter[k] != null).map((k) => `${k}=${filter[k]}`)].join(' '));

  if (filter.on !== true) {
    add('filter-on', 'FAIL', `filter is off for this film${filter.level != null ? ` (level ${filter.level})` : ''}`);
    return finish();
  }
  add('filter-on', 'PASS', 'filter is on');

  const rk = bare(cur.contentId);
  const r = await fetchJson(`/api/v1/content-filter/${encodeURIComponent(rk)}/review`);
  if (!r || r.status === 0) {
    add('review', 'FAIL', `app unreachable at ${base}`);
    return finish();
  }
  const review = r?.status === 200 ? r.body : null;
  const acting = (review?.rows || []).filter((row) => row.acts !== false).length;
  if (!review || acting === 0) {
    add('review', 'FAIL', review ? 'no filtered parts act on this film' : `no review for ${rk} (status ${r?.status})`);
    return finish();
  }
  if (review.audit?.fresh !== true) {
    add('review', 'FAIL', 'the parts list is being rebuilt — wait and run again');
    return finish();
  }
  const jobStatus = review.job?.status;
  if (jobStatus === 'queued' || jobStatus === 'running') {
    add('review', 'FAIL', `a refine is ${jobStatus} on this film — flags are blocked until it finishes`);
    return finish();
  }
  add('review', 'PASS', `${acting} acting parts, audit fresh=${review.audit?.fresh ?? null}, copyPart=${review.copyPart ?? null}, tvFlags=${review.tvFlags ?? 0}`);

  const copy = copyState(review, filter);
  if (copy === 'mismatch') {
    add('copy', 'FAIL', `screen plays copy ${filter.part} but the review was made on ${review.copyPart}`);
    return finish();
  }
  add('copy', 'PASS', copy === 'unconfirmed' ? 'copy unconfirmed (transcode)'
    : review.copyPart == null ? 'copy unrecorded' : `copy matches (${filter.part})`);

  add('flag-roundtrip', 'MANUAL', MANUAL_DETAIL);
  return finish();
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const screen = flag('screen');
  if (!screen) {
    process.stdout.write('usage: content-filter-rehearsal-check --screen <deviceId> [--app <baseUrl>]\n');
    process.exit(2);
  }
  let base = flag('app');
  if (!base) {
    const { getAppPort } = await import('../tests/_lib/configHelper.mjs');
    base = `http://localhost:${getAppPort()}`;
  }
  base = base.replace(/\/$/, '');
  const fetchJson = async (path) => {
    try {
      const res = await fetch(base + path, { method: 'GET' });
      let body = null;
      try { body = await res.json(); } catch { /* empty body */ }
      return { status: res.status, body };
    } catch (err) {
      return { status: 0, body: { error: err.message } };
    }
  };
  const { checks, ok } = await checkRehearsal({ screen, fetchJson, base });
  for (const c of checks) process.stdout.write(`${c.verdict.padEnd(7)}${c.name.padEnd(16)}${c.detail}\n`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
