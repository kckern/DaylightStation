import { SchoolButton } from '../portal/SchoolButton.jsx';
import "./ProgressOverview.scss";
import { useId, useMemo, useState } from 'react';
import OverviewDetail from "./OverviewDetail.jsx";
import { flattenCurriculumHistory } from "./curriculumHistoryFlatten.js";

const KIND_LABEL = {
  catalog: 'Catalog', subject: 'Subject', course: 'Course', unit: 'Unit', lesson: 'Lesson', module: 'Module',
};

/** Cross-surface progress/history view using the shared overview grammar. */
export default function CurriculumHistoryOverview({ history, resolveTitle = null }) {
  const [listView, setListView] = useState(false);
  const titleId = useId();
  const items = useMemo(() => flattenCurriculumHistory(history?.roots, resolveTitle), [history, resolveTitle]);
  if (items.length === 0) return null;

  return (
    <section className="school-progress-history" aria-labelledby={titleId}>
      <header className="school-progress-history__head">
        <div>
          <h3 id={titleId}>Learning history</h3>
          <p>Choose an item or use the arrow keys to explore.</p>
        </div>
        <SchoolButton variant="plain" type="button" onClick={() => setListView((value) => !value)}>
          {listView ? 'Compact map' : 'List view'}
        </SchoolButton>
      </header>
      <OverviewDetail
        items={items}
        ariaLabel="Curriculum progress history"
        columns={listView ? 1 : 4}
        className={listView ? 'is-list' : 'is-map'}
        renderItem={(item) => (
          <>
            <span className="school-progress-history__marker" aria-hidden="true" />
            <span className="school-progress-history__node-kind">{KIND_LABEL[item.kind] ?? item.kind}</span>
            <strong>{item.label}</strong>
            <span className="school-progress-history__node-stat">
              {item.summary.scorePercent === null
                ? `${item.summary.activityCount} ${item.summary.activityCount === 1 ? 'activity' : 'activities'}`
                : `${item.summary.scorePercent}%${item.summary.pendingCount > 0 ? ' provisional' : ''}`}
            </span>
          </>
        )}
        renderInspector={(item) => (
          <>
            {item.trail.length > 3 ? (
              <details className="school-progress-history__path">
                <summary>Curriculum path</summary>
                <p className="school-progress-history__trail">{item.trail.join(' › ')}</p>
              </details>
            ) : <div className="school-progress-history__trail">{item.trail.join(' › ')}</div>}
            <div className="school-progress-history__inspect-main">
              <div>
                <span>{KIND_LABEL[item.kind] ?? item.kind}</span>
                <strong>{item.label}</strong>
              </div>
              <dl>
                <div><dt>Activities</dt><dd>{item.summary.activityCount}</dd></div>
                <div><dt>Completed</dt><dd>{item.summary.completionCount}</dd></div>
                <div><dt>{item.summary.pendingCount > 0 && item.summary.scorePercent !== null ? 'Provisional accuracy' : 'Accuracy'}</dt><dd>{item.summary.scorePercent === null ? '—' : `${item.summary.scorePercent}%`}</dd></div>
                <div><dt>Last work</dt><dd>{dateLabel(item.summary.lastActivityAt)}</dd></div>
              </dl>
            </div>
          </>
        )}
      />
      {(history?.unscoped?.evidenceCount ?? 0) > 0 && (
        <p className="school-progress-history__unscoped">
          {history.unscoped.evidenceCount} {history.unscoped.evidenceCount === 1 ? 'record' : 'records'} not assigned to a curriculum path
        </p>
      )}
    </section>
  );
}

function dateLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

