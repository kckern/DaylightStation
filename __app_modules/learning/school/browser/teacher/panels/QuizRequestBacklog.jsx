import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
/**
 * QuizRequestBacklog — units children flagged as quiz-gated with no bank,
 * plus kid-filed retake asks (kind:'retake') and flags. The backlog shrinks two ways
 * (wave 2, teacher.quizrequests.clear): a request shows a "bank authored"
 * badge once a bank bound to its unit exists, and any request can be
 * dismissed through the gate — but a dismissal REQUIRES a reason, which is
 * delivered to the child as a note (advocacy A5: no silent verbs about
 * children). Retake asks are dismiss-only: since 2026-10-21 an on-screen
 * quiz retakes until passed and the runner files no new ones, so the rows
 * left are legacy and clear like any other.
 */
import { useState } from 'react';

import { usePanelFetch } from "../usePanelFetch.js";
import { useTeacherWrite } from "../useTeacherWrite.js";
import PanelFrame from "./PanelFrame.jsx";
import { teacherSessionPath, TEACHER_BASE } from "../teacherUrl.js";

export default function QuizRequestBacklog({ kids, onChanged }) {
  const schoolApi = useSchoolApi();
  const nameFor = (id) => kids.find((k) => k.id === id)?.name ?? id;
  const requests = usePanelFetch(() => schoolApi.quizRequests(), { panel: 'quiz-requests', notFoundAs: 'unavailable' });
  // A degraded/older endpoint must leave this auxiliary panel empty, never
  // take down the whole dashboard.  The server contract is an array.
  const items = Array.isArray(requests.data) ? requests.data : [];
  const { run, busy, errors } = useTeacherWrite({ panel: 'quiz-requests' });
  const [asking, setAsking] = useState(null); // row key whose reason box is open
  const [reason, setReason] = useState('');

  const dismiss = (r, key) => {
    run(key, ({ actorId }) => schoolApi.quizRequestDismiss({
      // kind + sessionId ride along so the server dismisses EXACTLY this row
      // — a retake ask and a flag on the same bank are different sentences.
      unitId: r.unitId ?? null, bankId: r.bankId ?? null,
      kind: r.kind ?? null, sessionId: r.sessionId ?? null, userId: r.userId,
      dismissedBy: actorId, reason: reason.trim(),
    }), { onSuccess: () => { setAsking(null); setReason(''); requests.retry(); onChanged?.(); } });
  };

  return (
    <PanelFrame title="Quiz requests" state={requests.state} retry={requests.retry} emptyCopy="No quiz requests waiting." unavailableCopy="Quiz requests aren't enabled on this install.">
      <ul className="teacher-quizreq">
        {items.map((r, i) => {
          const key = `${r.kind ?? 'quiz'}:${r.unitId ?? r.bankId}:${r.sessionId ?? ''}:${r.userId}`;
          return (
            <li key={`${key}:${i}`} className="teacher-quizreq__row">
              {r.kind === 'retake' && <span className="teacher-quizreq__kind">retake</span>}
              {r.kind === 'flag' && <span className="teacher-quizreq__kind teacher-quizreq__kind--flag">flag</span>}
              <h3>{r.unitTitle ?? r.title ?? r.bankTitle ?? 'Quiz request without a lesson title'}</h3>
              <span className="teacher-quizreq__meta">
                {r.kind === 'retake'
                  ? `wants another try — asked by ${nameFor(r.userId)}`
                  : r.kind === 'flag'
                    ? `says something seems wrong — ${nameFor(r.userId)}`
                    : `${r.materialTitle ? `${r.materialTitle} · ` : ''}Requested by ${nameFor(r.userId)}`}
              </span>
              {r.kind === 'flag' && r.note && (
                <span className="teacher-quizreq__note">&ldquo;{r.note}&rdquo;</span>
              )}
              {r.fulfilled && <span className="teacher-quizreq__done">Bank available</span>}
              {r.sessionId && (
                <a className="teacher-review__lesson" href={teacherSessionPath(r.userId, r.sessionId, TEACHER_BASE, { from: 'queue' })}>
                  Open quiz session →
                </a>
              )}
              {asking === key ? (
                <div className="teacher-quizreq__reason">
                  <label>
                    Reason for dismissal. {nameFor(r.userId)} will see this.
                    <textarea
                      rows={2}
                      value={reason}
                      aria-label="Dismissal reason"
                      onChange={event => setReason(event.target.value)}
                      maxLength={240}
                    />
                  </label>
                  <SchoolButton variant="secondary" density="compact" type="button" disabled={busy === key || !reason.trim()} onClick={() => dismiss(r, key)}>
                    Dismiss &amp; tell them
                  </SchoolButton>
                  <SchoolButton variant="plain" density="compact" type="button" onClick={() => { setAsking(null); setReason(''); }}>Cancel</SchoolButton>
                </div>
              ) : (
                <SchoolButton variant="secondary" density="compact" type="button" disabled={busy === key} onClick={() => { setAsking(key); setReason(''); }}>
                  Dismiss…
                </SchoolButton>
              )}
              {errors[key] && <p className="teacher-panel__error">{errors[key]}</p>}
            </li>
          );
        })}
      </ul>
    </PanelFrame>
  );
}
