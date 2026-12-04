import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { SchoolSelect } from '../../portal/SchoolSelect.jsx';
/**
 * AttestationPanel — "I verify this was done" (wave 5, spec D2): record a
 * gated override when the tech failed a child who did the work, and read
 * the attestation log. An attested unit unlocks its successor (planner +
 * milestones honor it); the report card never reads it — its own evidence
 * kind, always with a reason.
 */
import { useState } from 'react';

import { usePanelFetch } from "../usePanelFetch.js";
import PanelFrame from "./PanelFrame.jsx";
import { useTeacherWrite } from "../useTeacherWrite.js";
import { curriculumTitles } from "../curriculumTitles.js";
import { teacherDate } from "../teacherDates.js";
import { useActorName } from "../useActorName.js";

// `initialUnitId`: opened from a "needs a grown-up" link that named the
// lesson, so the form opens with it already picked.
export default function AttestationPanel({ learnerId, learnerName, initialUnitId = null }) {
  const schoolApi = useSchoolApi();
  const log = usePanelFetch(() => schoolApi.attestations(learnerId), {
    deps: [learnerId],
    panel: 'attestations',
    isEmpty: (d) => !(d?.entries ?? []).length,
  });
  const catalog = usePanelFetch(() => schoolApi.curriculumUnits(), {
    panel: 'attestation-catalog',
    notFoundAs: 'unavailable',
    isEmpty: (d) => !(d?.units ?? []).length,
  });
  const { run, busy, errors } = useTeacherWrite({ panel: 'attestations' });
  const actorName = useActorName();
  // The one row whose Retract is armed. Retracting re-locks the lesson after
  // the attested one, so it takes a second, deliberate tap (ReviewQueueView's
  // `voiding` arm).
  const [retracting, setRetracting] = useState(null);
  const retract = (a) => run(`retract:${a.id}`, ({ actorId }) => schoolApi.retract({
    kind: 'attestation', entryId: a.id, retractedBy: actorId,
  }), { onSuccess: () => { setRetracting((armed) => (armed === a.id ? null : armed)); log.retry(); } });
  const [open, setOpen] = useState(Boolean(initialUnitId));
  const [unitId, setUnitId] = useState(initialUnitId ?? '');
  const [reason, setReason] = useState('');

  const units = catalog.data?.units ?? [];
  const titles = curriculumTitles(units);
  const save = () => run('save', ({ actorId }) => schoolApi.postAttestation({
    learnerId, unitId, reason, attestedBy: actorId,
  }), { onSuccess: () => { setOpen(false); setReason(''); log.retry(); } });

  return (
    <PanelFrame title="Give credit for completed work" state={log.state} retry={log.retry} alwaysRender>
      {(log.state === 'ok' || log.state === 'empty') && (
        <>
          {log.state === 'empty' ? (
            <p className="teacher-panel__empty">No manual credit recorded for {learnerName ?? learnerId}.</p>
          ) : (
            <ul className="teacher-enrichment">
              {[...log.data.entries].reverse().map((a) => (
                <li key={a.id} className="teacher-enrichment__row">
                  <span className="teacher-enrichment__title">{titles.lesson(a.unitId)}</span>
                  <span className="teacher-enrichment__dates">{teacherDate(a.at)} — {actorName(a.attestedBy)}</span>
                  <span className="teacher-enrichment__note">{a.reason}</span>
                  {retracting === a.id ? (
                    <>
                      <SchoolButton variant="plain" type="button" disabled={busy === `retract:${a.id}`} onClick={() => retract(a)}>Confirm retract</SchoolButton>
                      <SchoolButton variant="plain" type="button" onClick={() => setRetracting(null)}>Cancel</SchoolButton>
                    </>
                  ) : (
                    <SchoolButton variant="plain" type="button" disabled={busy === `retract:${a.id}`} onClick={() => setRetracting(a.id)}>Retract</SchoolButton>
                  )}
                  {errors[`retract:${a.id}`] && <p className="teacher-panel__error">{errors[`retract:${a.id}`]}</p>}
                </li>
              ))}
            </ul>
          )}
          {!open && catalog.state === 'ok' && (
            <SchoolButton variant="plain" type="button" className="teacher-assignments__edit" onClick={() => setOpen(true)}>Give credit</SchoolButton>
          )}
          {open && (
            <div className="teacher-enrichment__form">
              {unitId && <p id="teacher-credit-lesson" className="teacher-credit-lesson">Selected lesson: {titles.lesson(unitId)}</p>}
              <SchoolSelect className="teacher-credit-lesson-select" aria-label="Unit to attest" aria-describedby={unitId ? 'teacher-credit-lesson' : undefined} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                <option value="">Choose a lesson…</option>
                {units.map((u) => <option key={u.unitId} value={u.unitId}>{titles.lesson(u.unitId)}</option>)}
              </SchoolSelect>
              <textarea
                aria-label="Reason"
                placeholder="What work did the student complete? (required)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="teacher-assignments__actions">
                <SchoolButton variant="plain" type="button" disabled={busy === 'save' || !unitId || !reason.trim()} onClick={save}>Save credit</SchoolButton>
                <SchoolButton variant="plain" type="button" onClick={() => setOpen(false)}>Cancel</SchoolButton>
              </div>
              {errors.save && <p className="teacher-panel__error">{errors.save}</p>}
            </div>
          )}
        </>
      )}
    </PanelFrame>
  );
}
