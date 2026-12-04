import { SubmitButton } from '#frontend/lib/ui/SubmitButton.jsx';
import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
/**
 * PrintPendingView — over-budget print jobs awaiting a grown-up, with
 * approve/deny (wave 2, teacher.print.decide). Approve prints and logs with
 * the approver's stamp; deny drops the job. Server-authoritative refresh;
 * a refusal marks only its own job.
 *
 * Two reads ride alongside the decision, neither of which may take the panel
 * down (audit 4.3): a preview link to the sheet itself — the same read
 * `previewPrintable` gives an approver by design (teacher reference §6),
 * used until now only by the child's own Print Center — and the requester's
 * rolling quota, so "over budget" comes with "by how much" rather than a
 * bare number of pages. The quota is ONE read per distinct child on the
 * list, not one per job: two pending jobs from the same kid share it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { usePanelFetch } from "../usePanelFetch.js";
import { useTeacherWrite } from "../useTeacherWrite.js";
import { teacherLog } from "../teacherLog.js";
import PanelFrame from "./PanelFrame.jsx";
import { waitAge } from "./waitAge.js";

/**
 * One quota read per distinct `userId` on the current job list, keyed off a
 * joined string so a rerender with the same ids (a busy/error state change,
 * for instance) does not refire it. A failed read simply leaves that child
 * absent from the map — the quota LINE renders nothing, approve/deny are
 * untouched either way.
 */
function useQuotaByUser(userIds) {
  const schoolApi = useSchoolApi();
  const key = userIds.join(',');
  const [quotaByUser, setQuotaByUser] = useState({});
  useEffect(() => {
    let alive = true;
    if (!key) { setQuotaByUser({}); return undefined; }
    key.split(',').forEach((userId) => {
      schoolApi.printQuota(userId).then((response) => {
        if (!alive) return;
        if (!response.ok) {
          teacherLog.fetch('print-quota-failed', { userId, status: response.status });
          return;
        }
        setQuotaByUser((current) => ({ ...current, [userId]: response.data }));
      }).catch(() => {
        if (alive) teacherLog.fetchError('print-quota-threw', { userId });
      });
    });
    return () => { alive = false; };
     
  }, [key, schoolApi]);
  return quotaByUser;
}

export default function PrintPendingView({ kids, onChanged }) {
  const schoolApi = useSchoolApi();
  const nameFor = (id) => kids.find((k) => k.id === id)?.name ?? id;
  // 404 = the feature isn't wired on this install — the quiet unavailable
  // copy, never a Retry that can't succeed.
  const pending = usePanelFetch(() => schoolApi.printPending(), { panel: 'print-pending', notFoundAs: 'unavailable' });
  const [decisions, setDecisions] = useState({ byId: new Set(), latest: null });
  const [attempted, setAttempted] = useState({});
  const resultRef = useRef(null);
  const [refreshResult, setRefreshResult] = useState(null);
  const refreshRef = useRef(null);
  const refreshStatusRef = useRef(null);
  const jobs = useMemo(() => (Array.isArray(pending.data) ? pending.data.filter(job => !decisions.byId.has(job.id)) : []), [pending.data, decisions.byId]);
  const { run, busy, errors } = useTeacherWrite({ panel: 'print-pending' });
  const userIds = useMemo(() => [...new Set(jobs.map((job) => job.userId).filter(Boolean))], [jobs]);
  const quotaByUser = useQuotaByUser(userIds);

  useEffect(() => {
    if (decisions.latest && document.activeElement === document.body) resultRef.current?.focus();
  }, [decisions.latest]);

  const decide = (job, decision) => {
    setRefreshResult(null);
    setAttempted(current => ({ ...current, [job.id]: decision }));
    return run(job.id, ({ actorId }) => (
      decision === 'approve'
        ? schoolApi.printApprove(job.id, { approver: actorId })
        : schoolApi.printDeny(job.id, { approver: actorId })
    ), { onSuccess: () => {
      setDecisions(current => ({
        byId: new Set(current.byId).add(job.id),
        latest: { decision, label: job.label ?? job.title ?? 'Untitled worksheet', learner: nameFor(job.userId) },
      }));
      pending.retry();
      onChanged?.();
    } });
  };
  const state = pending.state === 'ok' && !jobs.length ? (pending.error ? 'error' : 'empty') : pending.state;
  const stale = pending.state === 'ok' && (pending.stale || pending.error);
  const latest = decisions.latest;

  useEffect(() => {
    const refresh = refreshRef.current;
    if (pending.refreshing || !refresh) return;
    refreshRef.current = null;
    if (!stale) setRefreshResult({ focus: refresh.focus });
  }, [pending.refreshing, stale]);

  useEffect(() => {
    if (refreshResult?.focus && document.activeElement === document.body) refreshStatusRef.current?.focus();
  }, [refreshResult]);

  return (
    <PanelFrame title="Print approvals" state={state} retry={pending.retry} emptyCopy="No prints waiting."
      unavailableCopy="Print approvals aren't enabled on this install."
      feedback={<>
        {refreshResult && !stale && <p className="teacher-prints__refresh-result" role="status" ref={refreshStatusRef} tabIndex={-1}>Queue refreshed.</p>}
        {latest && <div className="teacher-prints__result" role="status" ref={resultRef} tabIndex={-1}>
          <strong>{latest.decision === 'approve' ? 'Sent to printer' : 'Request declined'}</strong>
          <span>{latest.label}</span>
          <span className="teacher-prints__learner">{latest.learner}</span>
        </div>}
      </>}>
      {stale && (
        <div className="teacher-prints__warning">
          {pending.refreshing
            ? <p role="status">Checking the queue before you can decide.</p>
            : <p role="alert">Couldn’t verify the queue. Refresh before deciding.</p>}
          <SubmitButton as={SchoolButton} type="button" variant="secondary" density="compact" pending={pending.refreshing}
            onBlur={event => { if (event.relatedTarget && refreshRef.current) refreshRef.current.focus = false; }}
            onClick={event => {
              setRefreshResult(null);
              refreshRef.current = { focus: document.activeElement === event.currentTarget };
              pending.retry();
            }}>
            {pending.refreshing ? 'Checking…' : 'Refresh requests'}
          </SubmitButton>
        </div>
      )}
      <ul className="teacher-prints">
        {jobs.map((job) => {
          const quota = quotaByUser[job.userId];
          const age = waitAge(job.at);
          const failedDecision = errors[job.id] ? attempted[job.id] : null;
          const activeDecision = busy === job.id ? attempted[job.id] : null;
          const approving = activeDecision === 'approve';
          const declining = activeDecision === 'deny';
          return (
            <li key={job.id} className="teacher-prints__job">
              <div className="teacher-prints__details">
                <strong>{job.label ?? job.title ?? 'Untitled worksheet'}</strong>
                <span>{nameFor(job.userId)} · {job.pages} {job.pages === 1 ? 'page' : 'pages'} total{job.copies > 1 ? ` for ${job.copies} copies` : ''}</span>
                {age && <span>{age === '0m' ? 'Just requested' : `Waiting ${age}`}</span>}
                {quota && <span>{quota.pagesInWindow} of {quota.pagesPerWindow} pages this window</span>}
              </div>
              <div className="teacher-prints__actions" aria-busy={busy === job.id}>
                {job.printableId && (
                  <a className="teacher-prints__preview" href={schoolApi.printablePreviewUrl(job.printableId)} target="_blank" rel="noreferrer">
                    Preview sheet
                  </a>
                )}
                <SubmitButton as={SchoolButton} type="button" className="teacher-prints__approve" variant="secondary"
                  density="compact" pending={approving} disabled={Boolean(busy || stale)} onClick={() => decide(job, 'approve')}>
                  {approving ? 'Approving…' : failedDecision === 'approve' ? 'Retry approval' : 'Approve and print'}
                </SubmitButton>
                <SubmitButton as={SchoolButton} type="button" className="teacher-prints__deny" variant="plain"
                  density="compact" pending={declining} disabled={Boolean(busy || stale)} onClick={() => decide(job, 'deny')}>
                  {declining ? 'Declining…' : failedDecision === 'deny' ? 'Retry denial' : 'Deny'}
                </SubmitButton>
              </div>
              {busy === job.id && <p className="teacher-prints__status" role="status">Saving decision…</p>}
              {errors[job.id] && <p className="teacher-panel__error" role="alert">{errors[job.id]}</p>}
            </li>
          );
        })}
      </ul>
    </PanelFrame>
  );
}
