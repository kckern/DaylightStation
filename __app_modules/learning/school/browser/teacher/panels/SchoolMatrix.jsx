import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
/**
 * SchoolMatrix — the bird's-eye view (admin advocacy A4): every learner ×
 * every published course on ONE grid, composed client-side from three reads
 * that already existed and that nothing consumed together:
 *
 *   GET /lifecycle/assignments        — every learner's assignment record
 *   GET /lifecycle/curriculum/units   — the published catalog (course ids)
 *   GET /lifecycle/syllabi            — syllabus titles, for naming a cell's enrollment
 *
 * The grid flags what no per-learner view can: a course NOBODY is enrolled
 * in (zero-enrollment column), and an assignment naming a course the catalog
 * no longer publishes (dead reference — rendered loud, since the planner
 * silently omits that subject from the child's day). Each cell also carries
 * its enrollment (syllabus, profile, managed vs. hand-authored) for the
 * enrollment editor built on top of this model.
 *
 * With `learnerId` the course list is scoped to one child — the learner's
 * Courses tab, where enrolling is a step away from the courses it lists.
 * The school-wide notes go: another child's record is not an orphan, and a
 * course "nobody" takes only means "not this child", which the — cells say.
 * `refreshKey` / `onChanged` keep it in step with that tab's Assignments panel.
 */
import { useMemo, useState } from 'react';

import { usePanelFetch } from "../usePanelFetch.js";
import PanelFrame from "./PanelFrame.jsx";
import EnrollmentDrawer from "./EnrollmentDrawer.jsx";
import { curriculumTitles } from "../curriculumTitles.js";
import { labelize } from "../labelize.js";
import { deriveMatrix } from "./schoolMatrixModel.js";

export default function SchoolMatrix({ kids, title = 'The whole school', learnerId = null, refreshKey = 0, onChanged }) {
  const schoolApi = useSchoolApi();
  const assignments = usePanelFetch(() => schoolApi.allAssignments(), { deps: [refreshKey], panel: 'matrix-assignments' });
  const units = usePanelFetch(() => schoolApi.curriculumUnits(), { panel: 'matrix-units', notFoundAs: 'unavailable' });
  const syllabi = usePanelFetch(() => schoolApi.syllabi(), { panel: 'matrix-syllabi', nullAs: 'empty' });
  const [open, setOpen] = useState(null);
  const [search, setSearch] = useState('');
  const scoped = Boolean(learnerId);
  const shown = useMemo(() => (scoped ? (kids ?? []).filter((kid) => kid.id === learnerId) : kids), [kids, learnerId, scoped]);

  const model = useMemo(() => deriveMatrix({
    assignments: assignments.data?.assignments ?? [],
    units: units.data?.units ?? (Array.isArray(units.data) ? units.data : []),
    syllabi: syllabi.data?.syllabi ?? [],
    kids: shown,
  }), [assignments.data, units.data, syllabi.data, shown]);

  const state = assignments.state === 'ok' && units.state === 'ok' ? 'ok'
    : assignments.state === 'loading' || units.state === 'loading' ? 'loading'
      : assignments.state === 'ok' || units.state === 'ok' ? 'ok' : units.state;
  const titles = curriculumTitles(units.data?.units ?? (Array.isArray(units.data) ? units.data : []));

  const learnerRow = scoped ? model.rows[0] : null;
  const courses = learnerRow ? model.courseIds.map((id) => ({
    id, course: titles.course(id), cell: learnerRow.cells[id],
    canEnroll: (syllabi.data?.syllabi ?? []).some((syllabus) => syllabus.courseId === id),
  })).filter(({ course }) => course.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(Boolean(b.cell)) - Number(Boolean(a.cell)) || a.course.localeCompare(b.course)) : [];

  // Courses are the axis that grows; students are fixed at a handful.
  // Transposed, full course titles read left-aligned and the student columns
  // stay narrow at any catalog size (UX audit C11).
  return (
    <PanelFrame title={title} state={state} retry={() => { assignments.retry(); units.retry(); }} emptyCopy="No courses published yet.">
      <div className="teacher-matrix" data-testid="school-matrix">
        {scoped ? (
          <>
            {model.courseIds.length > 0 && (
              <label className="teacher-manage__search">
                Find a course
                <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
            )}
            {courses.length === 0 && <p className="teacher-panel__empty" role="status">{search.trim() ? 'No courses match your search.' : 'No courses published yet.'}</p>}
            <ul className="teacher-enrollment-list">
              {courses.map(({ id, course, cell, canEnroll }) => (
                <li key={id} className="teacher-enrollment-list__course">
                  <div>
                    <strong>{course}</strong>
                    <span>{cell ? (cell.syllabusTitle ?? (cell.hasEnrollment ? 'Hand-authored enrollment' : 'Assigned')) : canEnroll ? 'Not enrolled' : 'No published syllabus'}</span>
                  </div>
                  <SchoolButton variant="secondary" type="button" aria-label={`${learnerRow.name}, ${course}`}
                    onClick={(event) => setOpen({ learnerId: learnerRow.learnerId, courseId: id, trigger: event.currentTarget })}>
                    {cell ? 'Manage' : canEnroll ? 'Enroll' : 'Details'}
                  </SchoolButton>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <table className="teacher-matrix__grid teacher-matrix__grid--courses-as-rows">
              <thead>
                <tr>
                  <th className="teacher-matrix__course-head">Course</th>
                  {model.rows.map((row) => <th key={row.learnerId}>{row.name}</th>)}
                </tr>
              </thead>
              <tbody>
                {model.courseIds.map((id) => (
                  <tr key={id} className={!scoped && model.unenrolled.includes(id) ? 'is-unenrolled' : ''}>
                    <th scope="row" className="teacher-matrix__course-title">{titles.course(id)}</th>
                    {model.rows.map((row) => {
                      const cell = row.cells[id];
                      return (
                        <td key={row.learnerId} className={cell ? 'is-assigned' : ''}>
                          <SchoolButton variant="plain"
                            type="button"
                            className="teacher-matrix__cell"
                            onClick={(event) => setOpen({ learnerId: row.learnerId, courseId: id, trigger: event.currentTarget })}
                            aria-label={`${row.name}, ${titles.course(id)}`}
                          >
                            {cell
                              ? `${cell.syllabusTitle ?? 'Enrolled'}${cell.profile ? ` · ${cell.profile}` : ''}${(cell.hasEnrollment && !cell.managed) ? ' ⚑' : ''}`
                              : '—'}
                          </SchoolButton>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="teacher-matrix__legend">⚑ hand-authored enrollment · — not enrolled</p>
          </>
        )}
        {open && (
          <EnrollmentDrawer
            key={`${open.learnerId}:${open.courseId}`}
            learner={(kids ?? []).find((k) => k.id === open.learnerId) ?? { id: open.learnerId, name: open.learnerId }}
            courseId={open.courseId}
            courseTitle={titles.course(open.courseId)}
            cell={model.rows.find((r) => r.learnerId === open.learnerId)?.cells[open.courseId] ?? null}
            syllabi={syllabi.data?.syllabi ?? []}
            baseUpdatedAt={(assignments.data?.assignments ?? []).find((a) => a.learnerId === open.learnerId)?.updatedAt ?? null}
            returnFocus={open.trigger}
            onClose={() => setOpen(null)}
            onChanged={() => { assignments.retry(); onChanged?.(); }}
          />
        )}
        {model.rows.some((r) => r.deadRefs.length > 0) && (
          <div className="teacher-matrix__dead" data-testid="matrix-dead-refs">
            <p>Assignments naming courses the catalog no longer publishes — these subjects are silently missing from the child&rsquo;s day:</p>
            <ul>
              {model.rows.filter((r) => r.deadRefs.length).map((r) => (
                <li key={r.learnerId}><strong>{r.name}</strong>: {r.deadRefs.map(labelize).join(', ')}</li>
              ))}
            </ul>
          </div>
        )}
        {!scoped && model.unenrolled.length > 0 && (
          <p className="teacher-matrix__note" data-testid="matrix-unenrolled">
            Unassigned courses ({model.unenrolled.length}) — tap a — cell above to enroll someone.
          </p>
        )}
        {!scoped && model.orphanLearners.length > 0 && (
          <p className="teacher-matrix__note teacher-matrix__note--orphan" data-testid="matrix-orphans">
            Assignment records exist for ids not on the roster: {model.orphanLearners.join(', ')}
          </p>
        )}
      </div>
    </PanelFrame>
  );
}
