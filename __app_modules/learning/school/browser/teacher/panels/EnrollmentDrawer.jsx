import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolDialogFrame } from '../../portal/SchoolDialogFrame.jsx';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { SchoolSelect } from '../../portal/SchoolSelect.jsx';
/**
 * The enrollment editor for one learner × one course. Enrolling materializes a
 * syllabus through `createCourseEnrollment`; the resulting order is a SNAPSHOT,
 * so editing the syllabus afterwards does not reach this learner —
 * re-materializing is the explicit act, and it is refused server-side while any
 * session on this course is open.
 */
import { useEffect, useRef, useState } from 'react';

import { useTeacherWrite } from "../useTeacherWrite.js";
import { teacherLog } from "../teacherLog.js";
import { teacherSectionPath } from "../teacherUrl.js";

export default function EnrollmentDrawer({ learner, courseId, courseTitle = 'Course title unavailable', cell, syllabi = [], baseUpdatedAt = null, returnFocus = null, onClose, onChanged }) {
  const schoolApi = useSchoolApi();
  const { run, busy, errors } = useTeacherWrite({ panel: 'enrollment' });
  const offered = syllabi.filter((s) => s.courseId === courseId);
  const [selected, setChoice] = useState(null);
  const prior = offered.find((syllabus) => syllabus.syllabusId === cell?.syllabusId);
  const choice = selected ?? prior?.syllabusId ?? offered[0]?.syllabusId ?? '';
  const syllabiPath = `${teacherSectionPath('curriculum')}#manage-syllabi`;
  const syllabusTitle = offered.find((syllabus) => syllabus.syllabusId === choice)?.title ?? choice;
  // Structural changes to a child's program are two-tap (the module's
  // arm→confirm house pattern): first tap names the consequence, second acts.
  const [armed, setArmed] = useState(null); // 'enroll' | 'rematerialize' | 'unenroll' | null
  const opener = useRef(returnFocus);
  const confirmRef = useRef(null);
  const primaryRef = useRef(null);
  const removeRef = useRef(null);
  const cancelled = useRef(null);
  useEffect(() => {
    if (armed) {
      confirmRef.current?.focus();
    } else if (cancelled.current) {
      (cancelled.current === 'unenroll' ? removeRef : primaryRef).current?.focus();
      cancelled.current = null;
    }
  }, [armed]);

  // These are state changes, not fetches — and the syllabus is the whole point
  // of the change, so it travels with them. `teacher.write.*` filtered to one
  // learner reads as what a grown-up did to that child's plan.
  const after = (event) => () => {
    teacherLog.write(event, { learnerId: learner.id, courseId, syllabusId: choice });
    onChanged?.();
    onClose?.();
  };

  const enroll = (rematerialize) => run(rematerialize ? 'rematerialize' : 'enroll', ({ actorId }) => schoolApi.enroll(learner.id, {
    syllabusId: choice, rematerialize, enrolledBy: actorId, baseUpdatedAt,
  }), { onSuccess: after(rematerialize ? 'enrollment-rematerialized' : 'enrollment-created') });

  const unenroll = () => run('unenroll', ({ actorId }) => schoolApi.unenroll(learner.id, courseId, {
    removedBy: actorId, baseUpdatedAt,
  }), { onSuccess: after('enrollment-removed') });

  const actions = armed ? (
    <div className="teacher-drawer__actions teacher-drawer__confirm">
      <p role="status">
        {armed === 'enroll' && `Enroll ${learner.name} using “${syllabusTitle}”?`}
        {armed === 'rematerialize' && `Rebuild from “${syllabusTitle}”? This replaces the current lesson order.`}
        {armed === 'unenroll' && `Remove ${courseTitle} from ${learner.name}’s program?`}
      </p>
      <SchoolButton ref={confirmRef} variant={armed === 'unenroll' ? 'plain' : 'primary'}
        className={armed === 'unenroll' ? 'teacher-danger-btn' : ''} type="button" disabled={Boolean(busy)}
        onClick={() => { const action = armed; setArmed(null); if (action === 'unenroll') unenroll(); else enroll(action === 'rematerialize'); }}>
        {armed === 'enroll' ? 'Confirm enrollment' : armed === 'rematerialize' ? 'Rebuild lesson order' : 'Confirm removal'}
      </SchoolButton>
      <SchoolButton variant="secondary" type="button" onClick={() => { cancelled.current = armed; setArmed(null); }}>Cancel</SchoolButton>
    </div>
  ) : !cell?.enrolled && offered.length === 0 ? null : (
    <div className="teacher-drawer__actions">
      {!cell?.enrolled ? (
        <SchoolButton ref={primaryRef} variant="primary" type="button" disabled={!choice || Boolean(busy)} onClick={() => setArmed('enroll')}>Enroll</SchoolButton>
      ) : (
        <>
          <SchoolButton ref={primaryRef} variant="primary" type="button" disabled={!choice || Boolean(busy)} onClick={() => setArmed('rematerialize')}>Rebuild from syllabus</SchoolButton>
          <SchoolButton ref={removeRef} className="teacher-danger-btn" variant="plain" type="button" disabled={Boolean(busy)} onClick={() => setArmed('unenroll')}>Remove enrollment</SchoolButton>
        </>
      )}
    </div>
  );

  return (
    <SchoolDialogFrame className="teacher-course-editor teacher-drawer" data-testid="enrollment-drawer"
      title={courseTitle} description={learner.name} label={`${learner.name} — ${courseTitle}`}
      closeLabel="Close" closeDisabled={Boolean(busy)} returnFocusRef={opener} onClose={() => onClose?.()}
      feedback={busy ? 'Saving enrollment…' : null} actions={actions}>

      {/* These three facts are read-only for a reason: their one home is the
          syllabus (`EnrollLearner.mjs` copies profile/passing off it at
          materialization time), and a second place to set the same value is
          how the two-vocabularies problem starts (__docs/reference/school/teacher.md
          §7). What they were missing was a way OUT — a `managed` cell (has a
          syllabusId) links each fact to the syllabus that actually set it, on
          the Curriculum page's Syllabi panel, instead of dead-ending here. A
          hand-authored cell has no syllabus to send anyone to, so it stays
          plain text. */}
      {cell?.enrolled && (
        <dl className="teacher-drawer__facts">
          <dt>Current syllabus</dt>
          <dd>{cell.managed
            ? <a href={syllabiPath} title="Edit on Manage → Syllabi">{cell.syllabusTitle}</a>
            : <em>not managed by a syllabus</em>}</dd>
          <dt>Profile</dt>
          <dd>{cell.profile == null
            ? <em>none</em>
            : cell.managed
              ? <a href={syllabiPath} title="Set by the syllabus — edit on Manage → Syllabi">{cell.profile}</a>
              : cell.profile}</dd>
          <dt>Pass score</dt>
          <dd>{cell.passing == null
            ? <em>course default</em>
            : cell.managed
              ? <a href={syllabiPath} title="Set by the syllabus — edit on Manage → Syllabi">{`${cell.passing}%`}</a>
              : `${cell.passing}%`}</dd>
        </dl>
      )}

      {cell?.hasEnrollment && !cell?.managed && (
        <p className="teacher-drawer__note">
          This enrollment was written by hand. {offered.length > 0 && 'Rebuilding from a syllabus replaces the current lesson order.'}
        </p>
      )}

      {!armed && (offered.length === 0 ? (
        <div className="teacher-drawer__unavailable">
          <p>No syllabus published for this course yet.</p>
          <a href={syllabiPath}>Manage syllabi</a>
        </div>
      ) : (
        <div className="teacher-drawer__pick">
          {offered.length > 1 ? (
            <>
              <label>
                {cell?.enrolled ? 'Syllabus to rebuild from' : 'Syllabus for enrollment'}
                <SchoolSelect disabled={Boolean(busy)} value={choice} onChange={(e) => setChoice(e.target.value)}>
                  {offered.map((s) => <option key={s.syllabusId} value={s.syllabusId}>{s.title}</option>)}
                </SchoolSelect>
              </label>
              <p>{syllabusTitle}</p>
            </>
          ) : (
            <p>{cell?.enrolled ? 'Syllabus to rebuild from' : 'Syllabus for enrollment'}<strong>{syllabusTitle}</strong></p>
          )}
        </div>
      ))}

      {['enroll', 'rematerialize', 'unenroll'].map((key) => errors[key] && (
        <p key={key} className="teacher-panel__error" role="alert">{errors[key]}</p>
      ))}
    </SchoolDialogFrame>
  );
}
