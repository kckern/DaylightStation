import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
/**
 * FrozenHistory — the learner's closed periods (FROZEN records with
 * closedBy/closedAt). Tapping a row fetches and expands that one frozen
 * record (the same wrapper, with periodId). Closing a period is
 * `ClosePeriodPanel`, rendered directly below this in `RecordsTab` — it does
 * not live here.
 *
 * A supersede-close ARCHIVES the freeze it replaces rather than destroying
 * it (`{periodId}.v<n>.yml`), but that preserved history is a different read
 * (`GET /report-card/frozen/versions`, learner+period scoped) and lives on
 * School Operations' System health panel, not duplicated in this list — one
 * home per thing.
 */
import { useState } from 'react';

import { usePanelFetch } from "../usePanelFetch.js";
import PanelFrame from "./PanelFrame.jsx";
import { curriculumTitles } from "../curriculumTitles.js";
import { teacherDate } from "../teacherDates.js";
import { teacherSectionPath } from "../teacherUrl.js";
import { useActorName } from "../useActorName.js";

function FrozenRecord({ learnerId, periodId, titles }) {
  const schoolApi = useSchoolApi();
  const record = usePanelFetch(() => schoolApi.reportCardFrozen({ learnerId, periodId }), {
    deps: [learnerId, periodId],
    panel: 'frozen-record',
  });
  if (record.state === 'loading') return <div className="teacher-panel__skeleton" aria-hidden />;
  if (record.state !== 'ok') {
    return (
      <p className="teacher-panel__error">
        Couldn&rsquo;t load the frozen record.
        <SchoolButton variant="plain" type="button" className="teacher-panel__retry" onClick={record.retry}>Retry</SchoolButton>
      </p>
    );
  }
  const data = record.data;
  return (
    <div className="teacher-frozen__detail">
      <span className="teacher-reportcard__mode">FROZEN</span>
      <ul className="teacher-reportcard__courses">
        {(data.courses ?? []).map((c) => (
          <li key={c.courseId}>
            <span>{titles.course(c.courseId)}</span>
            <span>{typeof c.coursePercent === 'number' ? `${Math.round(c.coursePercent)}%` : '—'}</span>
          </li>
        ))}
      </ul>
      <p className="teacher-reportcard__meta">
        {data.activeDays?.total ?? 0} active days · {data.pendingReview ?? 0} were awaiting review at close
      </p>
    </div>
  );
}

export default function FrozenHistory({ learnerId, periods = [], refreshKey = 0 }) {
  const schoolApi = useSchoolApi();
  const [openPeriodId, setOpenPeriodId] = useState(null);
  const actorName = useActorName();
  const frozen = usePanelFetch(() => schoolApi.reportCardFrozen({ learnerId }), {
    deps: [learnerId, refreshKey],
    panel: 'frozen-history',
    isEmpty: (d) => !(Array.isArray(d) ? d : []).length,
  });
  const catalog = usePanelFetch(() => schoolApi.curriculumUnits(), { panel: 'frozen-history-catalog', notFoundAs: 'unavailable' });
  const titles = curriculumTitles(catalog.data?.units ?? []);
  return (
    <>
      <PanelFrame title="Closed periods" state={frozen.state} retry={frozen.retry} emptyCopy="No periods closed yet.">
        <ul className="teacher-frozen">
          {(Array.isArray(frozen.data) ? frozen.data : []).map((rec) => {
            const label = rec.period?.label ?? periods.find((period) => period.periodId === rec.periodId)?.label ?? rec.periodId;
            const expanded = openPeriodId === rec.periodId;
            return (
              <li key={rec.periodId} className="teacher-frozen__row">
                <SchoolButton variant="secondary" type="button" className="teacher-frozen__toggle"
                  aria-expanded={expanded}
                  onClick={() => setOpenPeriodId(expanded ? null : rec.periodId)}>
                  <span className="teacher-frozen__period">{label} · Saved report</span>
                  <span className="teacher-frozen__meta">
                    Closed by {actorName(rec.closedBy)}{rec.closedAt ? ` on ${teacherDate(rec.closedAt)}` : ''}
                  </span>
                </SchoolButton>
                <a className="teacher-pdf-pill" target="_blank" rel="noreferrer"
                  href={`/api/v1/school/report-card/frozen?learnerId=${encodeURIComponent(learnerId)}&periodId=${encodeURIComponent(rec.periodId)}&format=pdf`}>
                  PDF · Saved report · {label}
                </a>
                {expanded && <FrozenRecord learnerId={learnerId} periodId={rec.periodId} titles={titles} />}
              </li>
            );
          })}
        </ul>
      </PanelFrame>
      {/* A supersede archives rather than destroys — School Operations' System
          health panel is where that preserved history is actually readable
          (learner+period scoped there too); this is a pointer, not a second
          copy of the list. */}
      <a className="teacher-frozen__health-link" href={teacherSectionPath('operations')}>
        See preserved versions of a superseded freeze in System health →
      </a>
    </>
  );
}
