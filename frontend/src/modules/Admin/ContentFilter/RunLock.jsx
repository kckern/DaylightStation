import { useEffect, useState } from 'react';
import { Button, Progress, Text } from '@mantine/core';
import { IconLock } from '@tabler/icons-react';
import { DaylightAPI } from '../../../lib/api.mjs';
import { createAppLogger } from '../../../lib/ui/index.js';
import { elapsedText, formatEta, measureEta, runPhases } from './runProgress.js';

const logger = createAppLogger('admin').child('content-filter');
const API = 'api/v1/content-filter';
const TICK_MS = 15000;

// What the run holds back. A subtitles read runs before the film has a list: there is no card or strip to lock yet.
const LOCKED = {
  subtitles: 'Its parts appear here when the read finishes. Stopping it keeps nothing, and the film goes back to Start a filter.',
  other: 'Effects, timing and the card are locked until it finishes, so its results cannot overwrite your changes. Play, step and listen still work.',
};
const WHAT = { make: 'Making this film’s filter', 'send-back': 'Re-measuring parts you sent back', stage: 'Running a filter step', subtitles: 'Reading this film’s subtitles' };

/**
 * What a run on this film is doing, at the controls it locks (owner, 2026-11-30: a greyed strip with
 * the reason in small grey text at the bottom read as a broken page). Says what runs, the phase in
 * plain words with its count, how long it has run, the ETA when known, that effects, timing and the
 * card are locked until it finishes, and offers Stop (confirmed: nothing from the run is kept).
 */
export function RunLock({ ratingKey, job, onChanged = () => {} }) {
  const [, tick] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { logger.info('content_filter.review.run_lock_shown', { rk: ratingKey, runId: job?.id ?? null, kind: job?.kind ?? null }); }, [ratingKey, job?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!job) return null;
  const phases = runPhases(job);
  const now = phases.find((p) => p.state === 'running') || null;
  const progress = job.steps?.find((s) => s.name === 'refine')?.progress || null;
  const eta = formatEta(measureEta({ progress, now: Date.now() }));
  const startedAt = job.startedAt || job.steps?.find((s) => s.startedAt)?.startedAt || job.queuedAt || null;
  const elapsed = elapsedText(startedAt);
  const queued = job.status === 'queued';
  const stop = async () => {
    setPending(true); setNotice(null);
    logger.info('content_filter.review.run_lock_stop', { rk: ratingKey, runId: job.id });
    try { await DaylightAPI(`${API}/${encodeURIComponent(ratingKey)}/jobs/${encodeURIComponent(job.id)}/cancel`, {}, 'POST'); onChanged(); } catch (err) {
      logger.warn('content_filter.review.run_lock_stop_failed', { rk: ratingKey, runId: job.id, error: err.message });
      setNotice(err.message || 'The run did not stop.');
    } finally { setPending(false); setConfirm(false); }
  };
  return (
    <div className="cf-runlock" role="status" aria-live="polite" data-run={job.kind}>
      <div className="cf-runlock__head">
        <IconLock size={18} aria-hidden="true" className="cf-runlock__icon" />
        <Text size="sm" fw={600}>{queued ? 'A filter run is waiting to start' : (WHAT[job.kind] || WHAT.stage)}</Text>
        {elapsed && !queued ? <Text size="sm" c="dimmed">{`· running ${elapsed}`}</Text> : null}
      </div>
      {now ? <Text size="sm">{now.count ? `${now.label} — ${now.count.done} of ${now.count.total}` : `${now.label}…`}{eta ? ` · ${eta} left` : ''}</Text> : null}
      {now?.count ? <Progress value={(100 * now.count.done) / now.count.total} size="sm" aria-label="Measured" /> : <Progress value={100} size="sm" striped animated aria-label="Working" />}
      {/* Only while the subtitles are being read is there no card yet; a later step (the check) locks as any run does. */}
      <Text size="sm">{now?.key === 'subtitles' ? LOCKED.subtitles : LOCKED.other}</Text>
      <div className="cf-runlock__actions">
        {confirm ? (
          <>
            <Text size="sm">Stop this run? Nothing from it is kept.</Text>
            <Button size="compact-xs" color="red" loading={pending} onClick={stop}>Stop run</Button>
            <Button size="compact-xs" variant="subtle" onClick={() => setConfirm(false)}>Keep running</Button>
          </>
        ) : <Button size="compact-xs" variant="default" onClick={() => setConfirm(true)}>Stop the run…</Button>}
      </div>
      {notice ? <Text size="sm" c="red">{notice}</Text> : null}
    </div>
  );
}

export default RunLock;
