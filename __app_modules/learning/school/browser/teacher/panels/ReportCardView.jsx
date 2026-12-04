import { useSchoolApi } from '../../runtime/useSchoolApi.js';
/**
 * ReportCardView — the live period snapshot for one learner, recomputed on
 * every read. It reads DRAFT while the period is open; once `closed`, it says
 * so, and that this is still a recompute, not the frozen copy. An
 * ok-but-null body is the backend's "report cards not wired" tell and maps to
 * `unavailable`, never to a quiet nothing-graded-yet zero-state (spec §4.3).
 * The PDF link renders the same snapshot server-side.
 */

import { usePanelFetch } from "../usePanelFetch.js";
import PanelFrame from "./PanelFrame.jsx";
import { curriculumTitles } from "../curriculumTitles.js";

export default function ReportCardView({ learnerId, periodId, periodLabel, closed = false }) {
  const schoolApi = useSchoolApi();
  const card = usePanelFetch(() => schoolApi.reportCard({ learnerId, periodId }), {
    deps: [learnerId, periodId],
    panel: 'report-card',
    nullAs: 'unavailable',
  });
  // Material display names live in the materials catalog (advocacy B6): the
  // card's own label is deliberately the honest raw id, so the join to a
  // human name happens here, presentation-side.
  const materials = usePanelFetch(() => schoolApi.materials(), { panel: 'materials-labels' });
  const curriculum = usePanelFetch(() => schoolApi.curriculumUnits(), { panel: 'report-card-catalog', notFoundAs: 'unavailable' });
  const titles = curriculumTitles(curriculum.data?.units ?? []);
  const materialLabel = (id) => {
    const hit = (materials.data?.materials ?? []).find((m) => m.id === id);
    return hit?.label ?? hit?.title ?? 'Material title unavailable';
  };
  const data = card.data;
  return (
    <PanelFrame
      title="Report card"
      state={card.state}
      retry={card.retry}
      emptyCopy="Nothing graded this period yet."
      unavailableCopy="The report card isn't available on this install."
    >
      {data && (
        <div className="teacher-reportcard">
          <div className="teacher-reportcard__head">
            <div className="teacher-reportcard__state">
              <span className="teacher-reportcard__mode">{closed ? 'Live grades' : 'DRAFT'}</span>
              {periodLabel && <a className="teacher-reports__period-link" href="#report-sections">{periodLabel}</a>}
              {closed && <p>Period closed. The saved report is under Records and closing the period.</p>}
            </div>
            <a
              className="teacher-pdf-pill"
              href={`/api/v1/school/report-card?learnerId=${encodeURIComponent(learnerId)}&periodId=${encodeURIComponent(periodId)}&format=pdf`}
              target="_blank"
              rel="noreferrer"
            >
              PDF · Live report card{periodLabel ? ` · ${periodLabel}` : ''}
            </a>
          </div>
          <h3 className="teacher-reportcard__section">Course grades</h3>
          {(data.courses ?? []).length === 0 && <p className="teacher-reportcard__meta">No course grades for this period.</p>}
          <ul className="teacher-reportcard__courses">
            {(data.courses ?? []).map((c) => (
              <li key={c.courseId}>
                <span>{titles.course(c.courseId)}</span>
                <span className="teacher-reportcard__grade">
                  {typeof c.coursePercent === 'number' ? `${Math.round(c.coursePercent)}%` : '—'}
                  {typeof c.coursePercent === 'number' && (
                    <a
                      className="teacher-reportcard__cert"
                      href={`/api/v1/school/certificate?learnerId=${encodeURIComponent(learnerId)}&periodId=${encodeURIComponent(periodId)}&courseId=${encodeURIComponent(c.courseId)}&format=pdf`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Certificate
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {/* Catalog drift, named (admin advocacy A2): graded work whose
              unit was re-cut out of the catalog is FLAGGED here, not erased. */}
          {(data.unresolvedUnits ?? []).length > 0 && (
            <div className="teacher-reportcard__drift" data-testid="unresolved-units">
              <p className="teacher-reportcard__drift-title">
                Recorded work no longer in the catalog — these grades count toward no course:
              </p>
              <ul>
                {data.unresolvedUnits.map((u) => (
                  <li key={u.unitId}>
                    <span>{titles.lesson(u.unitId)}</span>
                    <span>{u.sessions} session{u.sessions === 1 ? '' : 's'} · best {u.bestPercent}%</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(data.materials ?? []).length > 0 && (
            <>
              {/* Distinct list, distinct unit of measure — labeled so it never
                  reads as more graded courses with a different format. */}
              <p className="teacher-reportcard__materials-label">Study materials · units completed</p>
              <ul className="teacher-reportcard__materials">
                {data.materials.map((m) => (
                  <li key={m.materialId}>
                    <span>{materialLabel(m.materialId)}</span>
                    <span>{m.unitsDone} / {m.unitTotal} units</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(data.remediationArcs ?? []).length > 0 && (
            <ul className="teacher-reportcard__arcs">
              {data.remediationArcs.map((arc) => (
                <li key={`${arc.originalSessionId}:${arc.remediationSessionId}`}>
                  <span>{titles.lesson(arc.unitId)}</span>
                  <span>remediation {arc.result ?? 'open'}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="teacher-reportcard__meta">
            {data.activeDays?.total ?? 0} active days · {data.pendingReview ?? 0} awaiting review
          </p>
          {data.courses?.length > 0 && data.courses.every((course) => course.policy === 'best-of-unit-mean-v1') && (
            <p className="teacher-reportcard__meta">Course grades average the best score for each graded unit.</p>
          )}
          {data.concepts && (data.concepts.mastered?.length || data.concepts.developing?.length) ? (
            <div className="teacher-reportcard__concepts">
              {data.concepts.mastered?.length > 0 && (
                <p>Mastered: {data.concepts.mastered.map((c) => c.label ?? c.conceptId).join(', ')}</p>
              )}
              {data.concepts.developing?.length > 0 && (
                <p>Developing: {data.concepts.developing.map((c) => c.label ?? c.conceptId).join(', ')}</p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </PanelFrame>
  );
}
