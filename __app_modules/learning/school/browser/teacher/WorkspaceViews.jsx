import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { useTeacherWorkspaceApi } from '../runtime/useSchoolFeatureApi.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolDialogFrame } from '../portal/SchoolDialogFrame.jsx';
import { SchoolSelect } from '../portal/SchoolSelect.jsx';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';


import { usePanelFetch } from "./usePanelFetch.js";
import { useTeacherWrite } from "./useTeacherWrite.js";
import { useTeacherProfile } from "./TeacherProfileContext.jsx";
import { labelize } from "./labelize.js";
import DebriefsPanel from "./panels/DebriefsPanel.jsx";
import PanelFrame from "./panels/PanelFrame.jsx";
import TodayTab from "./tabs/TodayTab.jsx";
import RecordsTab from "./tabs/RecordsTab.jsx";
import AssignmentsView from "./panels/AssignmentsView.jsx";
import MilestonesPanel from "./panels/MilestonesPanel.jsx";
import SchoolMatrix from "./panels/SchoolMatrix.jsx";
import CurriculumBrowser from "./panels/CurriculumBrowser.jsx";
import CurriculumCatalog from "./panels/CurriculumCatalog.jsx";
import SyllabiPanel from "./panels/SyllabiPanel.jsx";
import ActiveOverrides from "./panels/ActiveOverrides.jsx";
import SystemHealthPanel from "./panels/SystemHealthPanel.jsx";
import PeriodsTimeline from "./panels/PeriodsTimeline.jsx";
import DaysOffPanel from "./panels/DaysOffPanel.jsx";
import EnrichmentPanel from "./panels/EnrichmentPanel.jsx";
import ReviewQueueView from "./panels/ReviewQueueView.jsx";
import AnswerSheetPairingQueue from "./panels/AnswerSheetPairingQueue.jsx";
import PrintPendingView from "./panels/PrintPendingView.jsx";
import QuizRequestBacklog from "./panels/QuizRequestBacklog.jsx";
import FeedbackNotes, { NoteComposer } from "./panels/FeedbackNotes.jsx";
import AttestationPanel from "./panels/AttestationPanel.jsx";
import ProgramDayBypassPanel from "./panels/ProgramDayBypassPanel.jsx";
import ReassignPanel from "./panels/ReassignPanel.jsx";
import StaleSessions from "./panels/StaleSessions.jsx";
import InterventionsIndex from "./panels/InterventionsIndex.jsx";
import IssuedArtifactCard from "./panels/IssuedArtifactCard.jsx";
import CompanionFinishCode from "./panels/CompanionFinishCode.jsx";
import LaunchPreviewAction from "./panels/LaunchPreviewAction.jsx";
import GradedWorksheet from "./panels/GradedWorksheet.jsx";
import LearnerDayView from "./panels/LearnerDayView.jsx";
import WeekGrid from "./panels/WeekGrid.jsx";
import ReadingShelfPanel from "./panels/ReadingShelfPanel.jsx";
import ReadingDetailPanel from "./panels/ReadingDetailPanel.jsx";
import CardLadderWordsPanel, { cardLadderEnrollments } from "./panels/CardLadderWordsPanel.jsx";
import CardLadderDaysPanel from "./panels/CardLadderDaysPanel.jsx";
import FlashcardReviewsPanel from "./panels/FlashcardReviewsPanel.jsx";
import SentenceLadderHistoryPanel from "./panels/SentenceLadderHistoryPanel.jsx";
import { isCardLadderPolicy } from "../Programs/Flashcards/CardLadder/cardLadderMode.js";
import { LessonIdentity, SubjectIdentity } from "./CurriculumIdentity.jsx";
import { teacherBaseFor, teacherDayPath, teacherLearnerOpsPath, teacherLearnerPath } from "./teacherUrl.js";
import { grownUpActionFor } from "./obligationCopy.js";
import { teacherLog } from "./teacherLog.js";
import { curriculumTitles } from "./curriculumTitles.js";
import { localDay, shiftDay, humanDate, humanDateTime } from "./teacherDates.js";
import { presentSessionState } from "./sessionPresentation.js";
import { useActorName } from "./useActorName.js";
import CoinsPanel from "./panels/CoinsPanel.jsx";
import CoinsRosterPanel from "./panels/CoinsRosterPanel.jsx";

const sessionIdOf = (session) => session?.sessionId ?? session?.id ?? null;
const dateOf = (session) => session?.updatedAt ?? session?.closedAt ?? session?.createdAt ?? session?.issuedAt ?? null;
const stateOf = (session) => session?.state ?? session?.status ?? session?.outcome?.result ?? session?.result ?? 'unknown';
const scoreLine = (session) => {
  const score = session?.effectiveScore ?? session?.machineScore;
  if (!score || score.correctCount == null || score.totalCount == null) {
    // Timeline rows carry only `gradedPercent`, so History showed no score at
    // all until this fallback existed.
    return typeof session?.gradedPercent === 'number' ? `${Math.round(session.gradedPercent)}%` : null;
  }
  return `${score.correctCount} of ${score.totalCount} correct${score.percent == null ? '' : ` · ${score.percent}%`}`;
};
function CapabilityNotice({ children }) {
  return <p className="teacher-capability-notice">{children}</p>;
}

function useAuthorizedTeacherRead() {
  // Authentication will wrap the teacher route as a whole. Until then, the
  // presence of this surface is the read boundary; a record read must not
  // force a local profile claim or silently turn into a sign-in failure.
  return useCallback(async (read) => read(), []);
}

const newIdempotencyKey = (prefix) => `${prefix}:${typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `${Date.now()}:${Math.random().toString(36).slice(2)}`}`;

/**
 * Timeline rows name their study day `day`; day-projection rows name it
 * `studyDay`. Reading only `studyDay` silently fell through to `updatedAt`,
 * so a Monday lesson rescanned on Friday filed itself under Friday.
 */
function studyDayOf(session) {
  return session.studyDay ?? session.day ?? (dateOf(session) ?? '').slice(0, 10) ?? 'undated';
}

function groupSessionsByDay(rows) {
  const groups = new Map();
  for (const session of rows) {
    const day = studyDayOf(session) || 'undated';
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(session);
  }
  return [...groups.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

/**
 * The learner's whole session history, grouped by study day. It was once
 * also the day-scoped list (a `window`/`studyDay` mode); the day record owns
 * that view now, so History is the only caller and the only mode.
 */
function SessionList({ learnerId, onOpenSession }) {
  const schoolApi = useSchoolApi();
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const authorizedRead = useAuthorizedTeacherRead();
  const [additional, setAdditional] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const sessions = usePanelFetch(async () => {
    const timeline = await authorizedRead(() => teacherWorkspaceApi.timeline(learnerId));
    if (timeline.status !== 404) return { ...timeline, data: timeline.data ? { sessions: timeline.data.items ?? [], nextCursor: timeline.data.nextCursor } : null };
    return schoolApi.learnerSessions(learnerId);
  }, {
    deps: [learnerId], panel: 'workspace-sessions', notFoundAs: 'unavailable',
    isEmpty: (data) => !(data?.sessions ?? []).length,
  });
  useEffect(() => { setAdditional([]); setNextCursor(sessions.data?.nextCursor ?? null); }, [learnerId, sessions.data]);
  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const response = await authorizedRead(() => teacherWorkspaceApi.timeline(learnerId, { before: nextCursor }));
    if (response.ok) {
      setAdditional((rows) => [...rows, ...(response.data?.items ?? [])]);
      setNextCursor(response.data?.nextCursor ?? null);
    }
    setLoadingMore(false);
  };
  const rows = [...(sessions.data?.sessions ?? []), ...additional];
  return (
    <PanelFrame title="Session history" state={sessions.state} retry={sessions.retry} emptyCopy="No sessions recorded." unavailableCopy="Session history is not enabled on this install.">
      {groupSessionsByDay(rows).map(([day, daySessions]) => (
        <section className="teacher-history-day" key={day}>
          <h3 className="teacher-history-day__heading">
            <a href={teacherDayPath(learnerId, day === 'undated' ? null : day)}>{humanDate(day) ?? 'Undated'}</a>
          </h3>
          <ul className="teacher-session-list">
            {daySessions.map((session, index) => {
              const id = sessionIdOf(session);
              return (
                <li key={id ?? index}>
                  <SchoolButton variant="plain" type="button" onClick={() => id && onOpenSession(id)} disabled={!id}>
                    <span className="teacher-session-list__identity"><LessonIdentity subject={session.subject} courseTitle={session.courseTitle ?? null}
                      moduleTitle={session.moduleTitle} lessonTitle={session.lessonTitle ?? session.title ?? 'Lesson title unavailable'}
                      posterUrl={session.posterUrl} compact />
                    </span>
                    <span className="teacher-session-list__status">
                      <span className={`teacher-status teacher-status--${stateOf(session)}`}>{presentSessionState(session).label}</span>
                      {scoreLine(session) && <small>{scoreLine(session)}</small>}
                    </span>
                  </SchoolButton>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {nextCursor && <SchoolButton variant="plain" type="button" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Loading…' : 'Load older sessions'}</SchoolButton>}
    </PanelFrame>
  );
}

export function DashboardView({ kids, onSelectLearner: _onSelectLearner, backlog = null, onOpenQueue }) {
  // The sidebar/students nav already navigates to workspaces; a duplicate
  // card grid promising "agenda … and repair" (names the tabs don't use)
  // was pure drift (UX audit F25/F26). The dashboard is the Today digest
  // plus a compact backlog summary — the queue owns the full lists.
  // Re-read on arrival: counts change elsewhere too (an inspector settle, a
  // reprint), and the dashboard should not show them a poll late.
  // Unless the shell just read them (a cold load): `refreshIfStale` skips that.
  useEffect(() => { (backlog?.refreshIfStale ?? backlog?.refresh)?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="teacher-view">
      {/* No hero: the first thing on Home is what needs a grown-up, then the
          children (audit 2026-10-29 — 470px of heading on a phone). */}
      <TodayTab kids={kids} backlog={backlog} onOpenQueue={onOpenQueue} />
    </div>
  );
}

/**
 * `onChanged` is the shell's `backlog.refresh`: every resolve, print and
 * dismiss here re-reads the badge count at once instead of on the next poll.
 */
export function QueueView({ kids, onChanged }) {
  const schoolApi = useSchoolApi();
  const review = usePanelFetch(() => schoolApi.lifecycleReview(), { panel: 'queue-review', notFoundAs: 'unavailable', isEmpty: (d) => !(d?.items ?? []).length });
  // Rows name their lesson. No catalog (or an unknown unit) leaves the row's
  // link reading "Open the lesson" rather than a placeholder title.
  const catalog = usePanelFetch(() => schoolApi.curriculumUnits(), { panel: 'queue-catalog', notFoundAs: 'unavailable' });
  const titleFor = useMemo(() => {
    const titles = curriculumTitles(catalog.data?.units ?? []);
    return (unitId) => {
      const title = unitId ? titles.lesson(unitId) : null;
      return title === 'Lesson title unavailable' ? null : title;
    };
  }, [catalog.data]);
    return (
    <div className="teacher-view teacher-queue">
      <div className="teacher-view__heading"><h2>Needs a grown-up</h2></div>
      <nav className="teacher-queue__sections" aria-label="Action queue sections">
        <a href="#queue-grading">Grading</a>
        <a href="#queue-pairing">Answer sheets</a>
        <a href="#queue-print">Print requests</a>
        <a href="#queue-quiz">Quiz requests</a>
      </nav>
      <div id="queue-grading">
        <PanelFrame title="Grading & review" state={review.state} retry={review.retry} emptyCopy="Nothing is waiting for a mark." unavailableCopy="The review queue is unavailable.">
          <ReviewQueueView items={review.data?.items ?? []} kids={kids} titleFor={titleFor} onResolved={() => { review.retry(); onChanged?.(); }} />
        </PanelFrame>
      </div>
      <div id="queue-pairing">
        <PanelFrame title="Answer-sheet pairing" state="ok">
          <AnswerSheetPairingQueue kids={kids} />
        </PanelFrame>
      </div>
      <div id="queue-print"><PrintPendingView kids={kids} onChanged={onChanged} /></div>
      <div id="queue-quiz"><QuizRequestBacklog kids={kids} onChanged={onChanged} /></div>
    </div>
  );
}

/**
 * `studyDay` defaults here rather than only in the shell so the screen is
 * correct when rendered directly — and so the default stays LOCAL, never the
 * UTC date, which flips to tomorrow every evening.
 */
export function LearnerDayScreen({ learnerId, learnerName, studyDay = localDay(), onChangeStudyDay, onOpenSession }) {
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div>
        <p className="teacher-view__eyebrow">Day record</p>
        <h2>{learnerName}&rsquo;s day</h2>
        <p>What was planned, what got done, and what is still open — for any school day.</p>
      </div></div>
      {/* The week always ends today, so stepping back through days below
          moves the highlight, not the reads. */}
      <WeekGrid learnerId={learnerId} endDay={localDay()} selectedDay={studyDay} onSelectDay={onChangeStudyDay} />
      <LearnerDayView
        learnerId={learnerId}
        learnerName={learnerName}
        studyDay={studyDay}
        onChangeStudyDay={onChangeStudyDay}
        onOpenSession={onOpenSession}
      />
    </div>
  );
}

function CourseContext({ courseId, lessonId = null, learnerId = null, showLessons = true }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const base = teacherBaseFor(globalThis.location?.pathname ?? '');
  const authorizedRead = useAuthorizedTeacherRead();
  const context = usePanelFetch(() => authorizedRead(() => (learnerId
    ? teacherWorkspaceApi.learnerCourse(learnerId, courseId)
    : lessonId ? teacherWorkspaceApi.lesson(courseId, lessonId) : teacherWorkspaceApi.course(courseId))), {
    deps: [courseId, lessonId, learnerId], panel: 'course-context', notFoundAs: 'unavailable',
  });
  const data = context.data;
  const course = data?.course ?? data;
  const title = lessonId && !showLessons
    ? data?.lessonTitle ?? data?.title ?? 'Lesson'
    : course?.courseTitle ?? course?.title ?? 'Course';
  const contextLine = lessonId && !showLessons
    ? [course?.courseTitle, course?.moduleTitle]
    : [course?.moduleTitle, course?.lessonTitle];
  const units = showLessons ? (data?.units?.length ? data.units : (data?.lessonId ? [data] : [])) : [];
  return (
    <PanelFrame title={title} state={context.state} retry={context.retry} unavailableCopy="This course context is unavailable.">
      <div className="teacher-course-context">
        {(course?.posterUrl ?? data?.posterUrl) && <img src={course.posterUrl ?? data.posterUrl} alt={`${course?.courseTitle ?? course?.title ?? 'Course'} cover`} />}
        <div>
          {(!lessonId || showLessons) && <SubjectIdentity subject={course?.subject} />}
          {contextLine.some(Boolean) && <p>{contextLine.filter(Boolean).join(' · ')}</p>}
          {data?.total != null && <p><strong>{data.completed} of {data.total}</strong> lessons complete</p>}
          {units.length > 0 && <ol>
            {units.map((unit) => (
              <li key={unit.unitId ?? unit.lessonId}>
                <a href={`${base}/curriculum/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(unit.unitId ?? unit.lessonId)}`}>
                  <LessonIdentity
                    compact
                    subject={unit.subject ?? course?.subject}
                    courseTitle={unit.courseTitle ?? course?.courseTitle ?? course?.title}
                    moduleTitle={unit.moduleTitle ?? null}
                    lessonTitle={unit.title ?? 'Lesson title unavailable'}
                    posterUrl={unit.posterUrl ?? course?.posterUrl ?? data?.posterUrl}
                  />
                </a>
                {unit.hasDocument && (
                  <a className="teacher-curriculum__preview" href={teacherWorkspaceApi.lessonPreviewUrl(courseId, unit.unitId ?? unit.lessonId)} target="_blank" rel="noreferrer">
                    Preview worksheet
                  </a>
                )}
                <span className={`teacher-status teacher-status--${unit.status ?? 'remaining'}`}>{labelize(unit.status ?? 'remaining')}</span>
              </li>
            ))}
          </ol>}
        </div>
      </div>
    </PanelFrame>
  );
}

function CurriculumExceptionPanel({ kids = [], courseId = '', lessonId = '', learnerId = '' }) {
  const schoolApi = useSchoolApi();
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const authorizedRead = useAuthorizedTeacherRead();
  const [refresh, setRefresh] = useState(0);
  const exceptions = usePanelFetch(() => authorizedRead(() => teacherWorkspaceApi.curriculumExceptions()), {
    deps: [refresh], panel: 'curriculum-exceptions', notFoundAs: 'unavailable',
  });
  const catalog = usePanelFetch(() => schoolApi.curriculumUnits(), {
    panel: 'curriculum-exceptions-catalog', notFoundAs: 'unavailable',
  });
  const units = catalog.data?.units ?? [];
  const titles = curriculumTitles(units);
  const courseIds = [...new Set(units.map((unit) => unit.courseId).filter(Boolean))];
  const modules = [...new Set(units.map((unit) => unit.module).filter(Boolean))];
  // Neutral by default: the most drastic decision and a preselected reason
  // must never be the zero-interaction path.
  // A `?learner` seeds the Student pick only if that learner is on the roster;
  // an unknown id would satisfy `valid` behind a select that names nobody.
  const seededLearner = kids.some((kid) => kid.id === learnerId) ? learnerId : '';
  const [form, setForm] = useState({ kind: '', learnerId: seededLearner, targetType: 'lesson',
    targetId: lessonId, courseId, replacementLessonId: '', reason: '' });
  // The roster can land after mount: seed once it does, and never overwrite a pick.
  useEffect(() => {
    if (!learnerId || form.learnerId) return;
    if (kids.some((kid) => kid.id === learnerId)) setForm((current) => ({ ...current, learnerId }));
  }, [kids, learnerId]); // eslint-disable-line react-hooks/exhaustive-deps
  // A preselected lesson's course comes from the catalog, which a user pick
  // (`change('targetId')`) would otherwise have filled.
  useEffect(() => {
    if (!lessonId || form.courseId) return;
    const unit = units.find((candidate) => candidate.unitId === lessonId);
    if (unit?.courseId) setForm((current) => ({ ...current, courseId: unit.courseId }));
  }, [lessonId, units.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Sent here for a lesson: bring the form into view once, after it and its
  // catalog have loaded. Scrolling on mount let the panels settling above and
  // this one's own skeleton push the form back below the fold.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!lessonId || scrolled.current) return;
    if (exceptions.state === 'loading' || catalog.state === 'loading') return;
    scrolled.current = true;
    document.getElementById('curriculum-exceptions')?.scrollIntoView?.({ block: 'start' });
  }, [lessonId, exceptions.state, catalog.state]);
  const [preview, setPreview] = useState(null);
  const [retracting, setRetracting] = useState(null);
  const [retractReason, setRetractReason] = useState('');
  const { run, busy, errors } = useTeacherWrite({ panel: 'curriculum-exceptions' });
  const change = (field) => (event) => {
    const value = event.target.value;
    setForm((current) => {
      const selectedUnit = field === 'targetId' && current.targetType === 'lesson'
        ? units.find((unit) => unit.unitId === value) : null;
      return { ...current, [field]: value,
        ...(selectedUnit ? { courseId: selectedUnit.courseId ?? '' } : {}),
        ...(field === 'kind' && value === 'paused' ? { learnerId: '', reason: '' } : {}) };
    });
    setPreview(null);
  };
  const valid = form.kind && form.targetId.trim() && form.reason.trim() && (form.kind === 'paused' || form.learnerId)
    && (form.kind !== 'replaced' || form.replacementLessonId.trim());
  const save = (apply) => run(`exception-${apply ? 'apply' : 'preview'}`, (auth) => teacherWorkspaceApi.changeCurriculumException({
    ...form, learnerId: form.kind === 'paused' ? null : form.learnerId, courseId: form.courseId || null,
    replacementLessonId: form.kind === 'replaced' ? form.replacementLessonId : null,
    decidedBy: auth.actorId, apply,
  }), { onSuccess: (data) => { setPreview(data); if (apply) setRefresh((n) => n + 1); } });
  const retract = (exception) => {
    run(`retract-${exception.exceptionId}`, (auth) => teacherWorkspaceApi.retractCurriculumException(exception.exceptionId,
      { reason: retractReason.trim(), retractedBy: auth.actorId, apply: true }),
    { onSuccess: () => { setRetracting(null); setRetractReason(''); setRefresh((n) => n + 1); } });
  };
  return <div id="curriculum-exceptions"><PanelFrame title="Curriculum exceptions" state={exceptions.state} retry={exceptions.retry} unavailableCopy="Curriculum exceptions are not enabled."><div className="teacher-exception-panel"><div className="teacher-form-grid">
    <label>Decision<SchoolSelect value={form.kind} onChange={change('kind')}><option value="">Choose…</option><option value="excused">Excused</option><option value="deferred">Deferred</option><option value="replaced">Replaced</option><option value="paused">Paused globally</option></SchoolSelect></label>
    {form.kind !== 'paused' && <label>Student<SchoolSelect value={form.learnerId} onChange={change('learnerId')}><option value="">Choose…</option>{kids.map((kid) => <option key={kid.id} value={kid.id}>{kid.name ?? kid.id}</option>)}</SchoolSelect></label>}
    <label>Target<SchoolSelect value={form.targetType} onChange={change('targetType')}><option value="lesson">Lesson</option><option value="module">Unit / module</option></SchoolSelect></label>
    <label>{form.targetType === 'lesson' ? 'Lesson' : 'Unit / module'}<SchoolSelect value={form.targetId} onChange={change('targetId')}><option value="">Choose…</option>{form.targetType === 'lesson' ? units.map((unit) => <option key={unit.unitId} value={unit.unitId}>{titles.lesson(unit.unitId)}</option>) : modules.map((module) => <option key={module} value={module}>{labelize(module)}</option>)}</SchoolSelect></label>
    <label>Course<SchoolSelect value={form.courseId} onChange={change('courseId')}><option value="">Any course</option>{courseIds.map((id) => <option key={id} value={id}>{titles.course(id)}</option>)}</SchoolSelect></label>
    {form.kind === 'replaced' && <label>Replacement lesson<SchoolSelect value={form.replacementLessonId} onChange={change('replacementLessonId')}><option value="">Choose…</option>{units.map((unit) => <option key={unit.unitId} value={unit.unitId}>{titles.lesson(unit.unitId)}</option>)}</SchoolSelect></label>}
    <label>Reason{form.kind === 'paused' ? <SchoolSelect value={form.reason} onChange={change('reason')}><option value="">Choose…</option><option value="defective">Defective</option><option value="garbled">Garbled</option><option value="missing">Missing</option><option value="broken">Broken</option><option value="inappropriate">Inappropriate</option></SchoolSelect> : <input value={form.reason} onChange={change('reason')} />}</label>
  </div><div className="teacher-action-row"><SchoolButton variant="plain" type="button" disabled={!valid || busy} onClick={() => save(false)}>Preview exception</SchoolButton>{preview && !preview.applied && <SchoolButton variant="plain" type="button" disabled={busy} onClick={() => save(true)}>Apply exception</SchoolButton>}</div>
  {errors['exception-preview'] && <p role="alert">{errors['exception-preview']}</p>}{errors['exception-apply'] && <p role="alert">{errors['exception-apply']}</p>}
  {preview?.effects && <p>Gate: {preview.effects.advancesGate ? 'satisfied without mastery' : preview.effects.remainsOutstanding ? 'still outstanding' : preview.effects.blocksNewWork ? 'new work blocked' : 'unchanged'}.</p>}
  <ul>{(exceptions.data?.active ?? []).map((exception) => <li key={exception.exceptionId}><strong>{labelize(exception.kind)}</strong> · {exception.learnerId ? (kids.find((kid) => kid.id === exception.learnerId)?.name ?? exception.learnerId) : 'Everyone'} · {exception.targetType === 'lesson' ? titles.lesson(exception.targetId) : labelize(exception.targetId)} · {exception.reason} {retracting === exception.exceptionId
    ? <span className="teacher-action-row">
      <input aria-label={`Retraction reason for ${exception.exceptionId}`} maxLength={240} placeholder="Why retract this?" value={retractReason} onChange={(event) => setRetractReason(event.target.value)} />
      <SchoolButton variant="plain" type="button" disabled={busy || !retractReason.trim()} onClick={() => retract(exception)}>Confirm retraction</SchoolButton>
      <SchoolButton variant="plain" type="button" onClick={() => { setRetracting(null); setRetractReason(''); }}>Cancel</SchoolButton>
    </span>
    : <SchoolButton variant="plain" type="button" disabled={busy} onClick={() => { setRetracting(exception.exceptionId); setRetractReason(''); }}>Retract</SchoolButton>}</li>)}</ul>
  </div></PanelFrame></div>;
}

export function CoursesView({ learnerId, learnerName, courseId, kids, PianoProgramsPanel }) {
  if (!PianoProgramsPanel) throw new Error("Installed teacher courses require the Piano programs panel");
  // Both panels below write this learner's assignment record; each bump
  // re-reads the other, so one screen never shows two versions of it.
  const [assignmentsRefresh, setAssignmentsRefresh] = useState(0);
  const [matrixRefresh, setMatrixRefresh] = useState(0);
  const pianoTools = useRef(null);
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Courses & enrollment</p><h2>{courseId ? 'Course details' : `${learnerName}’s program`}</h2><p>Operate published courses, enrollment, timing, pass bars, and milestones.</p></div></div>
      {courseId && <CourseContext courseId={courseId} learnerId={learnerId} />}
      <nav className="teacher-manage__links" aria-label="Student course tools">
        <a href="#student-enrollment">Enrollment</a>
        <a href="#student-assignments">Assignments</a>
        <a href="#student-milestones">Milestones</a>
        <a href="#student-piano" onClick={() => { pianoTools.current.open = true; }}>Piano</a>
      </nav>
      <div id="student-enrollment" className="teacher-manage__section" tabIndex={-1}>
        <SchoolMatrix kids={kids} learnerId={learnerId} title="Course enrollment" refreshKey={matrixRefresh} onChanged={() => setAssignmentsRefresh((n) => n + 1)} />
      </div>
      <div id="student-assignments" className="teacher-manage__section" tabIndex={-1}>
        <AssignmentsView learnerId={learnerId} learnerName={learnerName} refreshKey={assignmentsRefresh} onSaved={() => setMatrixRefresh((n) => n + 1)} />
      </div>
      <div id="student-milestones" className="teacher-manage__section" tabIndex={-1}><MilestonesPanel learnerId={learnerId} learnerName={learnerName} /></div>
      <details id="student-piano" ref={pianoTools} className="teacher-panel teacher-fold teacher-manage__section teacher-course-piano">
        <summary><h3 className="teacher-panel__title">Piano</h3></summary>
        <PianoProgramsPanel learnerId={learnerId} learnerName={learnerName} />
      </details>
    </div>
  );
}

export function HistoryView({ learnerId, learnerName, onOpenSession }) {
  const [feedbackRefresh, setFeedbackRefresh] = useState(0);
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Student history</p><h2>{learnerName} over time</h2><p>Sessions and feedback remain separate evidence lanes, joined here chronologically.</p></div></div>
      <SessionList learnerId={learnerId} onOpenSession={onOpenSession} />
      <FeedbackNotes key={feedbackRefresh} learnerId={learnerId} learnerName={learnerName} />
      <NoteComposer learnerId={learnerId} learnerName={learnerName} onSent={() => setFeedbackRefresh((n) => n + 1)} />
    </div>
  );
}

/** Which reading the URL says is open. */
function openReadingParam() {
  return new URLSearchParams(window.location.search).get('reading');
}

/**
 * The child's reading shelf, for a grown-up (teacher reading admin design §2).
 *
 * Two surfaces over one record: the shelf observes, and the detail a row opens
 * is where every correction verb lives. The open reading is a QUERY param, so
 * the URL is complete workspace state (`teacher.md` §2) — a refresh or a
 * pasted link comes back to the same reading, and closing it leaves the shelf
 * exactly where it was.
 *
 * **The detail renders only over a shelf that actually read.** A damaged year
 * of a child's evidence must never present as a shelf a grown-up starts
 * "fixing" (design §6), and a deep link is not an exception to that — which
 * is why the lockout lives here, above both panels, rather than inside either.
 */
export function ReadingView({ learnerId, learnerName, kids = [] }) {
  const [openReading, setOpenReading] = useState(openReadingParam);
  const [shelf, setShelf] = useState({ state: 'loading' });
  const shelfRef = useRef(null);
  const detailRef = useRef(null);
  const openerRef = useRef(null);
  // Bumped by every successful correction, so the shelf's counts and
  // projections come from the server rather than from a guess about what the
  // edit did to them.
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const onPop = () => setOpenReading(openReadingParam());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // A different child is a different shelf; the previous child's open reading
  // must not survive the switch.
  useEffect(() => { setOpenReading(openReadingParam()); }, [learnerId]);

  const show = useCallback((readingId, opener = null) => {
    if (opener) openerRef.current = opener;
    const url = new URL(window.location.href);
    if (readingId) url.searchParams.set('reading', readingId);
    else url.searchParams.delete('reading');
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setOpenReading(readingId);
  }, []);

  const detailOpen = shelf.state === 'ok' && Boolean(openReading);
  useLayoutEffect(() => {
    if (detailOpen) {
      detailRef.current?.focus();
    } else if (openerRef.current) {
      const opener = openerRef.current;
      openerRef.current = null;
      (opener.isConnected ? opener : shelfRef.current)?.focus();
    }
  }, [detailOpen, openReading]);

  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Reading</p><h2>{learnerName}’s shelf</h2><p>What they are reading, how much, and how consistently — and, from any row, the record itself.</p></div></div>
      <div hidden={detailOpen} ref={shelfRef} tabIndex={-1}>
        <ReadingShelfPanel
          learnerId={learnerId}
          refreshToken={refresh}
          onShelf={setShelf}
          onOpenReading={show}
          onAdded={() => setRefresh((value) => value + 1)}
        />
      </div>
      {detailOpen && (
        <div className="teacher-reading-record" ref={detailRef} tabIndex={-1}>
          <ReadingDetailPanel
            key={openReading}
            learnerId={learnerId}
            learnerName={learnerName}
            readingId={openReading}
            kids={kids}
            onClose={() => show(null)}
            onChanged={() => setRefresh((value) => value + 1)}
          />
        </div>
      )}
    </div>
  );
}

/**
 * WordsView — a grown-up's word-by-word controls, one `CardLadderWordsPanel`
 * per card-ladder deck the learner is enrolled in (`__docs/reference/school/
 * card-ladder.md` "Grown-up word controls"). Enrollments come out of the same
 * `programs` array `AssignmentsView` edits — a `flashcards` entry whose
 * `policy.mode` is `card-ladder`, each carrying its own `deckId` and `title`.
 */
export function WordsView({ learnerId, learnerName }) {
  const schoolApi = useSchoolApi();
  const assignment = usePanelFetch(() => schoolApi.assignments(learnerId), {
    deps: [learnerId], panel: 'card-ladder-words-enrollments', notFoundAs: 'empty',
    isEmpty: (d) => !cardLadderEnrollments(d?.programs).length,
  });
  const decks = cardLadderEnrollments(assignment.data?.programs);
  // Ordinary flashcard decks — the same `programs` array, without the card-ladder policy.
  const flashcardDeckIds = (Array.isArray(assignment.data?.programs) ? assignment.data.programs : [])
    .filter((entry) => entry?.programId === 'flashcards' && entry?.deckId && !isCardLadderPolicy(entry?.policy))
    .map((entry) => entry.deckId);
  // Each panel's new-word pool lists decks by name, its siblings' included.
  const deckTitles = Object.fromEntries(decks.filter((entry) => entry.title).map((entry) => [entry.deckId, entry.title]));
  return (
    <div className="teacher-view teacher-card-records">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Cards</p><h2>{learnerName}’s card ladder</h2><p>Every card this learner can meet, the controls to reset, master, exclude, or re-grade one by hand, and every answer they gave, day by day.</p></div></div>
      <PanelFrame title="Card-ladder decks" state={assignment.state} retry={assignment.retry}
        emptyCopy={`${learnerName ?? learnerId} is not enrolled in a card-ladder deck.`}
        unavailableCopy="Assignments are not enabled on this install.">
        {decks.map((entry) => (
          <Fragment key={entry.deckId}>
            {/* What they did first; the word table (state + grown-up controls)
                after it — a parent reads the days far more often than they
                reset a word (audit 2026-10-29, job 6). */}
            <CardLadderDaysPanel learnerId={learnerId} deckId={entry.deckId} title={entry.title ?? null} />
            <details className="teacher-manage-words">
              <summary>Manage words — state, reset, master, exclude, re-grade</summary>
              <CardLadderWordsPanel learnerId={learnerId} deckId={entry.deckId} title={entry.title ?? null} deckTitles={deckTitles} />
            </details>
          </Fragment>
        ))}
      </PanelFrame>
      {assignment.state !== 'loading' && (
        <FlashcardReviewsPanel learnerId={learnerId} learnerName={learnerName} enrolledDeckIds={flashcardDeckIds} />
      )}
    </div>
  );
}

/** One learner's sentence ladder, day by day (`SentenceLadderHistoryPanel`). */
export function SentencesView({ learnerId, learnerName }) {
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Sentences</p><h2>{learnerName}’s sentence ladder</h2><p>Every sentence they worked, day by day: what they typed against what was expected, the answers they asked to see, and their recordings.</p></div></div>
      <SentenceLadderHistoryPanel learnerId={learnerId} learnerName={learnerName} />
    </div>
  );
}

export function DebriefsView({ learnerId, learnerName }) {
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Debriefs</p><h2>{learnerName}’s debriefs</h2><p>What they said they learned, the questions asked, and how they answered.</p></div></div>
      <DebriefsPanel learnerId={learnerId} learnerName={learnerName} />
    </div>
  );
}

export function CoinsView({ learnerId, learnerName }) {
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Coins</p><h2>{learnerName}’s week in silver</h2><p>What this week’s work is worth under the household earn rules, and this learner’s own rates. A preview — nothing is paid until the bank opens.</p></div></div>
      <CoinsPanel learnerId={learnerId} learnerName={learnerName} />
    </div>
  );
}

export function CoinsRosterView({ onSelectLearner }) {
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Coins</p><h2>Where everyone’s week stands</h2><p>Silver earned this week, side by side in roster order — never ranked. Open a learner for the detail and their rates.</p></div></div>
      <CoinsRosterPanel onSelectLearner={onSelectLearner} />
    </div>
  );
}

export function ReportsView({ learnerId, kids }) {
  return <div className="teacher-view"><div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Reports & diagnosis</p><h2>Progress, grades, and pacing</h2><p>Live evidence, frozen records, mastery signals, retries, and blockers—without comparing siblings.</p></div></div><RecordsTab learnerId={learnerId} kids={kids} /></div>;
}

/**
 * `?reason`, `?subject`, `?unit` and `?day` say why the page was opened (see
 * `teacherLearnerOpsPath`): the problem is named and its repair preselected.
 */
export function LearnerOperationsView({ learnerId, learnerName, kids }) {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const focus = { reason: params.get('reason'), subject: params.get('subject'), unit: params.get('unit'), day: params.get('day') };
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading"><div><p className="teacher-view__eyebrow">Student operations</p><h2>Repair {learnerName}’s record</h2><p>Use the narrowest intervention that matches what actually happened. Every write is attributed and auditable.</p></div></div>
      {focus.reason && <OpsFocusNotice focus={focus} learnerId={learnerId} learnerName={learnerName} />}
      <div id="fix-credit" className="teacher-fix-target" tabIndex={-1}>
        <AttestationPanel learnerId={learnerId} learnerName={learnerName} initialUnitId={focus.unit} />
      </div>
      <ProgramDayBypassPanel learnerId={learnerId} learnerName={learnerName} />
      <ReassignPanel learnerId={learnerId} learnerName={learnerName} kids={kids} initialDay={focus.day} />
      <InterventionsIndex learnerId={learnerId} />
    </div>
  );
}

/** Why this page was opened, in words, with the two repairs that fit. */
function OpsFocusNotice({ focus, learnerId, learnerName }) {
  const action = grownUpActionFor(focus.reason);
  const schoolFix = `${teacherBaseFor(globalThis.location?.pathname ?? '')}/operations?${new URLSearchParams({
    ...(focus.unit ? { unit: focus.unit } : {}), learner: learnerId })}`;
  return (
    <section className="teacher-panel teacher-ops-focus" role="status">
      <h3 className="teacher-panel__title">{labelize(focus.subject ?? 'Lesson')}: {action.headline}</h3>
      <ul>
        <li>{learnerName} did the work, but the tech lost it? <a href="#fix-credit">Give credit</a>{focus.unit ? ' (lesson selected)' : ''}.</li>
        <li>The lesson itself is the problem? <a href={schoolFix}>Excuse or pause {focus.unit ? 'this' : 'a'} lesson for everyone →</a></li>
      </ul>
    </section>
  );
}

export function CurriculumView({ kids, courseId = null, lessonId = null }) {
  const base = teacherBaseFor(globalThis.location?.pathname ?? '');
  return (
    <div className="teacher-view teacher-manage">
      {courseId ? (
        <>
          <nav className="teacher-manage__links" aria-label="Curriculum navigation">
            <a href={`${base}/curriculum`}>All courses</a>
            {lessonId && <a href={`${base}/curriculum/${encodeURIComponent(courseId)}`}>All lessons in this course</a>}
          </nav>
          <CourseContext courseId={courseId} lessonId={lessonId} showLessons={false} />
          <CurriculumBrowser courseId={courseId} lessonId={lessonId} />
        </>
      ) : (
        <>
          <div className="teacher-view__heading"><div><h2>Manage curriculum</h2></div></div>
          <nav className="teacher-manage__links" aria-label="Manage sections">
            <a href="#manage-courses">Courses</a>
            {kids.length > 0 && <a href="#manage-enrollment">Enrollment</a>}
            <a href="#manage-syllabi">Syllabi</a>
            <a href="#manage-enrichment">Enrichment</a>
          </nav>
          <section id="manage-courses" className="teacher-manage__section" tabIndex={-1}>
            <CurriculumCatalog />
          </section>
          {kids.length > 0 && (
            <section id="manage-enrollment" className="teacher-panel teacher-manage__section" aria-labelledby="manage-enrollment-heading" tabIndex={-1}>
              <h3 id="manage-enrollment-heading" className="teacher-panel__title">Student enrollment</h3>
              <ul className="teacher-manage__students">
                {kids.map((kid) => (
                  <li key={kid.id}><a href={teacherLearnerPath(kid.id, 'courses', null, base)}>{kid.name}</a></li>
                ))}
              </ul>
            </section>
          )}
          <div id="manage-syllabi" className="teacher-manage__section" tabIndex={-1}><SyllabiPanel /></div>
          <div id="manage-enrichment" className="teacher-manage__section" tabIndex={-1}><EnrichmentPanel kids={kids} /></div>
        </>
      )}
    </div>
  );
}

/**
 * `?unit` and `?learner` come from a child's "excuse or pause this lesson for
 * everyone" link: the exception form opens on them and, once loaded, scrolls
 * into view (CurriculumExceptionPanel owns the scroll).
 */
export function OperationsView({ kids }) {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const unit = params.get('unit') ?? '';
  // ONE Fix page (owner ruling 2026-10-29): pick a child and their repairs
  // open here, above the school-wide ones — the old learner Operations tab and
  // School → Operations each held half of one chooser.
  const [learner, setLearner] = useState(() => params.get('learner') ?? '');
  // The rail's Fix (same path, no `?learner=`) and Back/Forward move the pick
  // with the URL; the page is not remounted for them.
  useEffect(() => {
    const onPop = () => setLearner(new URLSearchParams(window.location.search).get('learner') ?? '');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const chosen = kids.find((kid) => kid.id === learner) ?? null;
  const pick = (id) => {
    setLearner(id);
    teacherLog.nav('fix-learner', { learnerId: id || null });
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set('learner', id); else url.searchParams.delete('learner');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
    } catch { /* jsdom */ }
  };
  return (
    <div className="teacher-view">
      <div className="teacher-view__heading">
        <div><h2>Fix schoolwork</h2><p>Give credit, correct a record, or change what schoolwork is due.</p></div>
      </div>
      <div className="teacher-fix-picker teacher-fix-target" id="fix-sections" tabIndex={-1}>
        <label htmlFor="teacher-fix-learner">Student repairs</label>
        <SchoolSelect id="teacher-fix-learner" value={chosen?.id ?? ''} onChange={(event) => pick(event.target.value)}>
          <option value="">Choose a student</option>
          {kids.map((kid) => <option key={kid.id} value={kid.id}>{kid.name}</option>)}
        </SchoolSelect>
      </div>
      <nav className="teacher-fix-nav" aria-label="Fix tools">
        {chosen && <a href="#fix-student">Student record</a>}
        <a href="#fix-lessons">Lesson tools</a>
        <a href="#fix-calendar">School calendar</a>
        <a href="#fix-maintenance">Maintenance</a>
        <a href="#fix-guide">Repair guide</a>
      </nav>
      {chosen && (
        <section className="teacher-fix-section" id="fix-student" aria-labelledby="fix-student-title" key={chosen.id}>
          <div className="teacher-fix-section__heading">
            <h3 id="fix-student-title">{chosen.name}’s record</h3>
            <a href="#fix-sections" onClick={() => document.getElementById('teacher-fix-learner')?.focus()}>Change student</a>
          </div>
          <AttestationPanel learnerId={chosen.id} learnerName={chosen.name} initialUnitId={unit || null} />
          <ProgramDayBypassPanel learnerId={chosen.id} learnerName={chosen.name} />
          <ReassignPanel learnerId={chosen.id} learnerName={chosen.name} kids={kids} />
        </section>
      )}
      <section className="teacher-fix-section" id="fix-lessons" aria-labelledby="fix-lessons-title">
        <div className="teacher-fix-section__heading">
          <h3 id="fix-lessons-title">School lesson tools</h3>
          <a href="#fix-sections">Back to sections</a>
        </div>
        <CurriculumExceptionPanel kids={kids} lessonId={unit} learnerId={chosen?.id ?? ''} />
        <StaleSessions kids={kids} />
        <ActiveOverrides kids={kids} />
      </section>
      <section className="teacher-fix-section" id="fix-calendar" aria-labelledby="fix-calendar-title">
        <div className="teacher-fix-section__heading">
          <h3 id="fix-calendar-title">School calendar</h3>
          <a href="#fix-sections">Back to sections</a>
        </div>
        <DaysOffPanel kids={kids} />
        <PeriodsTimeline />
      </section>
      <section className="teacher-fix-section" id="fix-maintenance" aria-labelledby="fix-maintenance-title">
        <div className="teacher-fix-section__heading">
          <h3 id="fix-maintenance-title">Maintenance</h3>
          <a href="#fix-sections">Back to sections</a>
        </div>
        <BulkRegradePanel />
        <SystemHealthPanel kids={kids} />
      </section>
      <div className="teacher-fix-section" id="fix-guide">
        <InterventionsIndex learnerId={chosen?.id ?? null} schoolSections />
        <a href="#fix-sections">Back to sections</a>
      </div>
    </div>
  );
}

function BulkRegradePanel() {
  const schoolApi = useSchoolApi();
  const today = localDay();
  // A systematic regrade is about work already done: default to the last 30
  // days, not to an empty range ending today. A linked `?bank=` arrives filled
  // in; the shell keys this view by its query, so a new link is a fresh form.
  const monthAgo = shiftDay(today, -30);
  const bankFromUrl = new URLSearchParams(window.location.search).get('bank') ?? '';
  const [form, setForm] = useState({ bankId: bankFromUrl, fromDay: monthAgo, toDay: today, reason: '' });
  const [preview, setPreview] = useState(null);
  const { run, busy, errors } = useTeacherWrite({ panel: 'bulk-regrade' });
  const key = 'bulk-regrade';
  const valid = form.bankId.trim() && form.reason.trim() && form.fromDay && form.toDay && form.fromDay <= form.toDay;
  const body = ({ actorId }, apply) => ({
    ...form, bankId: form.bankId.trim(), reason: form.reason.trim(), regradedBy: actorId, apply,
  });
  const change = (field) => (event) => {
    setForm((value) => ({ ...value, [field]: event.target.value }));
    setPreview(null);
  };
  const previewRegrade = () => run(key, (auth) => schoolApi.regradeAttempts(body(auth, false)), { onSuccess: setPreview });
  const applyRegrade = () => run(key, (auth) => schoolApi.regradeAttempts(body(auth, true)), { onSuccess: setPreview });
  return (
    <section className="teacher-panel teacher-bulk-regrade">
      <h3 className="teacher-panel__title">Recheck past answers</h3>
      <p>Use the current grading rules to preview changes to past answers. Applying the preview records the revised grades.</p>
      <div className="teacher-form-grid">
        <label>Question bank ID <small>(subject/course/bank)</small><input value={form.bankId} onChange={change('bankId')} /></label>
        <label>From<input type="date" value={form.fromDay} onChange={change('fromDay')} /></label>
        <label>Through<input type="date" value={form.toDay} onChange={change('toDay')} /></label>
        <label>Reason<input value={form.reason} onChange={change('reason')} maxLength="240" placeholder="What systematic grading rule changed?" /></label>
      </div>
      {preview && <div className="teacher-action-preview"><strong>{preview.applied ? 'Regrade applied' : 'Impact preview'}</strong><p>{preview.checked} attempts checked; {preview.changed?.length ?? 0} corrections; {preview.sessionsAffected?.length ?? 0} sessions affected.</p></div>}
      <div className="teacher-action-row">
        <SchoolButton variant="plain" type="button" disabled={!valid || busy === key} onClick={previewRegrade}>Preview regrade</SchoolButton>
        {preview && !preview.applied && <SchoolButton variant="plain" type="button" className="teacher-danger-btn" disabled={busy === key} onClick={applyRegrade}>Apply {preview.changed?.length ?? 0} corrections</SchoolButton>}
      </div>
      {errors[key] && <p className="teacher-panel__error">{errors[key]}</p>}
    </section>
  );
}

function GradeImpactPreview({ preview, reason, headingRef, children, scoreLabel = 'Corrected score', reasonLabel = 'Correction reason' }) {
  const gradeText = (grade) => Number.isFinite(grade?.percent) ? `${Math.round(grade.percent)}%` : 'Ungraded';
  const delta = preview?.rewardReconciliation?.delta;
  const amount = Math.abs(delta);
  const rewardText = Number.isFinite(delta) && delta !== 0
    ? `This change will ${delta > 0 ? 'add' : 'remove'} ${amount} ${amount === 1 ? 'coin' : 'coins'}.`
    : preview?.rewardChanged ? 'This change will affect the reward.' : 'Rewards stay the same.';
  const outcome = preview.outcome?.result;
  return (
    <section className="teacher-grade-editor__preview" aria-label="Impact preview">
      <h3 ref={headingRef} tabIndex={-1}>Impact preview</h3>
      <dl>
        <div><dt>Current score</dt><dd>{gradeText(preview.previousEffectiveGrade)}</dd></div>
        <div><dt>{scoreLabel}</dt><dd>{gradeText(preview.effectiveGrade)}</dd></div>
        <div className="teacher-grade-editor__outcome"><dt>Outcome</dt><dd>{outcome === 'needs_remediation' ? 'Needs another try' : labelize(outcome ?? 'unchanged')}</dd></div>
      </dl>
      <p>{rewardText}</p>
      <p className="teacher-grade-editor__reason"><strong>{reasonLabel}</strong>{reason}</p>
      {children}
    </section>
  );
}

function GradeCorrection({ sessionId, revision, currentPercent, items = [], onApplied, primary = true }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const { pickerOpen } = useTeacherProfile();
  const [open, setOpen] = useState(false);
  const [percent, setPercent] = useState('');
  const [reason, setReason] = useState('');
  const [verdicts, setVerdicts] = useState({});
  const [preview, setPreview] = useState(null);
  const [operation, setOperation] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const opener = useRef(null);
  const previewHeading = useRef(null);
  const reasonInput = useRef(null);
  const returnToDraft = useRef(false);
  const { run, errors } = useTeacherWrite({ panel: 'grade-adjustment' });
  const key = `grade:${sessionId}`;
  const itemLevel = items.length > 0;
  const title = itemLevel ? 'Fix a marked answer' : 'Correct the score';
  const editedItems = items.filter((item) => verdicts[item.itemId] && verdicts[item.itemId] !== 'unchanged');
  const valid = Boolean(reason.trim()) && (itemLevel ? editedItems.length > 0
    : percent.trim() !== '' && Number.isFinite(Number(percent)) && Number(percent) >= 0 && Number(percent) <= 100);
  useLayoutEffect(() => {
    if (!open) return;
    if (preview) previewHeading.current?.focus({ preventScroll: true });
    else if (returnToDraft.current) {
      returnToDraft.current = false;
      reasonInput.current?.focus();
    }
  }, [open, preview]);
  const edit = () => {
    setPercent(currentPercent == null ? '' : String(Math.round(currentPercent)));
    setReason('');
    setVerdicts({});
    setPreview(null);
    setSubmitted(false);
    setOpen(true);
  };
  const submit = async (apply) => {
    if (operation || !valid || (apply && !preview)) return;
    const payload = {
      ...(itemLevel ? { itemVerdicts: items.map((item) => ({ itemId: item.itemId, verdict: verdicts[item.itemId] ?? 'unchanged' })) }
        : { percent: Number(percent) }),
      reason: reason.trim(),
      baseSeq: preview?.baseSeq ?? revision,
      adjustmentId: preview?.adjustmentId,
      apply,
    };
    setOperation(apply ? 'apply' : 'preview');
    setSubmitted(true);
    try {
      await run(key, ({ actorId }) => teacherWorkspaceApi.adjustGrade(sessionId, { ...payload, adjustedBy: actorId }), {
        awaitClaim: true,
        onSuccess: apply ? () => { setOpen(false); onApplied?.(); } : setPreview,
      });
    } finally {
      setOperation(null);
    }
  };
  return (
    <>
      <SchoolButton ref={opener} variant={primary ? 'primary' : 'secondary'} density="compact" type="button"
        onClick={edit}>{title}</SchoolButton>
      {open && (
        <SchoolDialogFrame title={title} closeLabel="Cancel"
          description={preview ? undefined : 'Preview the impact before applying the correction.'}
          className="teacher-course-editor teacher-grade-editor" onClose={() => setOpen(false)}
          returnFocusRef={opener} active={!pickerOpen} closeDisabled={Boolean(operation)}
          feedback={pickerOpen ? undefined : operation === 'apply' ? 'Applying correction…' : operation ? 'Preparing impact preview…' : undefined}
          actions={<>
            {preview && <SchoolButton variant="secondary" disabled={Boolean(operation)} onClick={() => {
              returnToDraft.current = true;
              setPreview(null);
            }}>Edit correction</SchoolButton>}
            <SchoolButton variant="primary" disabled={!valid || Boolean(operation)} onClick={() => submit(Boolean(preview))}>
              {preview ? 'Apply correction' : 'Preview correction'}
            </SchoolButton>
          </>}>
          {preview ? (
            <GradeImpactPreview preview={preview} reason={reason.trim()} headingRef={previewHeading}>
              {editedItems.length > 0 && <ul>
                {editedItems.map(item => <li key={item.itemId}>Question {item.questionNumber ?? items.indexOf(item) + 1} changes to {verdicts[item.itemId]}.</li>)}
              </ul>}
            </GradeImpactPreview>
          ) : (
            <div className="teacher-grade-editor__fields">
              {!itemLevel && <label>Effective percent <input type="number" min="0" max="100" value={percent}
                disabled={Boolean(operation)} onChange={event => setPercent(event.target.value)} /></label>}
              <label>Grade correction reason <input ref={reasonInput} maxLength={240} placeholder="What did the machine get wrong?" value={reason}
                disabled={Boolean(operation)} onChange={event => setReason(event.target.value)} /></label>
              {itemLevel && <fieldset className="teacher-item-verdicts" disabled={Boolean(operation)}>
                <legend>Printed questions</legend>
                {items.map((item, index) => (
                  <label key={item.itemId}>
                    <span>Question {item.questionNumber ?? index + 1}<small>Machine mark: {labelize(item.verdict ?? 'unresolved')}</small></span>
                    <SchoolSelect aria-label={`Verdict for question ${item.questionNumber ?? index + 1}`} value={verdicts[item.itemId] ?? 'unchanged'}
                      onChange={event => setVerdicts(current => ({ ...current, [item.itemId]: event.target.value }))}>
                      <option value="unchanged">Unchanged</option><option value="correct">Correct</option><option value="incorrect">Incorrect</option>
                    </SchoolSelect>
                  </label>
                ))}
              </fieldset>}
            </div>
          )}
          {submitted && errors[key] && <p className="teacher-panel__error" role="alert">{errors[key]}</p>}
        </SchoolDialogFrame>
      )}
    </>
  );
}

function GradeAdjustmentRetraction({ sessionId, adjustment, revision, onApplied }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const { pickerOpen } = useTeacherProfile();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState(null);
  const [operation, setOperation] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const opener = useRef(null);
  const previewHeading = useRef(null);
  const reasonInput = useRef(null);
  const returnToDraft = useRef(false);
  const retracted = useRef(null);
  const appliedHere = useRef(false);
  const { run, errors } = useTeacherWrite({ panel: 'grade-adjustment-retraction' });
  const key = `retract-grade:${adjustment.adjustmentId}`;
  useLayoutEffect(() => {
    if (preview && open) previewHeading.current?.focus({ preventScroll: true });
    else if (open && returnToDraft.current) {
      returnToDraft.current = false;
      reasonInput.current?.focus();
    }
  }, [open, preview]);
  useLayoutEffect(() => {
    if (adjustment.retracted && appliedHere.current) {
      appliedHere.current = false;
      retracted.current?.focus({ preventScroll: true });
    }
  }, [adjustment.retracted]);
  const edit = () => {
    setReason('');
    setPreview(null);
    setSubmitted(false);
    setOpen(true);
  };
  const submit = async (apply) => {
    if (operation || !reason.trim() || (apply && !preview)) return;
    setOperation(apply ? 'apply' : 'preview');
    setSubmitted(true);
    try {
      await run(key, ({ actorId }) => teacherWorkspaceApi.retractGradeAdjustment(sessionId, adjustment.adjustmentId, {
        reason: reason.trim(), retractedBy: actorId, baseSeq: preview?.baseSeq ?? revision, apply,
      }), { awaitClaim: true, onSuccess: apply ? () => {
        appliedHere.current = true;
        setOpen(false);
        onApplied?.();
      } : setPreview });
    } finally {
      setOperation(null);
    }
  };
  if (adjustment.retracted) return <span className="teacher-muted teacher-grade-editor__retracted" ref={retracted} tabIndex={-1}>Retracted</span>;
  return (
    <>
      <SchoolButton ref={opener} variant="secondary" density="compact" type="button" onClick={edit}>Retract…</SchoolButton>
      {open && (
        <SchoolDialogFrame title="Retract grade correction" closeLabel="Cancel"
          description={Number.isFinite(adjustment.percent) ? `${Math.round(adjustment.percent)}% correction` : 'Evidence correction'}
          className="teacher-course-editor teacher-grade-editor" onClose={() => setOpen(false)}
          returnFocusRef={opener} active={!pickerOpen} closeDisabled={Boolean(operation)}
          feedback={pickerOpen ? undefined : operation === 'apply' ? 'Retracting correction…' : operation ? 'Preparing impact preview…' : undefined}
          actions={<>
            {preview && <SchoolButton variant="secondary" disabled={Boolean(operation)} onClick={() => {
              returnToDraft.current = true;
              setPreview(null);
            }}>Edit reason</SchoolButton>}
            <SchoolButton variant="primary" bare={Boolean(preview)} className={preview ? 'teacher-danger-btn' : ''}
              disabled={!reason.trim() || Boolean(operation)} onClick={() => submit(Boolean(preview))}>
              {operation === 'apply' ? 'Retracting…' : preview ? 'Apply retraction' : 'Preview retraction'}
            </SchoolButton>
          </>}>
          {preview ? <GradeImpactPreview preview={preview} reason={reason.trim()} headingRef={previewHeading}
              scoreLabel="After retraction" reasonLabel="Retraction reason">
              <p>The correction stays in history.</p>
            </GradeImpactPreview>
            : <div className="teacher-grade-editor__fields">
              {adjustment.reason && <p className="teacher-grade-editor__original"><strong>Original reason</strong> {adjustment.reason}</p>}
              <label>Retraction reason<input ref={reasonInput} value={reason} maxLength={240}
                disabled={Boolean(operation)} onChange={event => setReason(event.target.value)} /></label>
            </div>}
          {submitted && errors[key] && <p className="teacher-panel__error" role="alert">{errors[key]}</p>}
        </SchoolDialogFrame>
      )}
    </>
  );
}

/**
 * The states a session can be settled by hand FROM: it came back, and marking
 * or closing never finished. Everything earlier belongs to the stuck-session
 * panel's Abandon, which is exactly the complement `MarkSessionAbandoned`
 * refuses — so the two surfaces never both offer a move, and never both
 * withhold one.
 */
const SETTLEABLE_STATES = new Set(['submitted', 'graded', 'outcome_recorded']);

/**
 * The use-case outcomes each half of a settle may report and still be finished.
 * Read as an ALLOW-list, not a deny-list: `awaiting_review` comes back 200 and
 * `ok`, but it means questions are still waiting on a person — closing after
 * one would report "that work has not been marked yet" and blame the wrong
 * half. Anything not named here stops the sequence.
 */
const MARKED_OUTCOMES = new Set(['graded', 'duplicate']);
const SETTLED_OUTCOMES = new Set(['settled', 'already_settled']);

/** What a use case said about itself, preferred over any generic HTTP text. */
const saidBy = (response, fallback) => {
  if (typeof response?.data?.message === 'string' && response.data.message) return response.data.message;
  if (typeof response?.data?.error === 'string' && response.data.error) return response.data.error;
  return fallback;
};

/**
 * Settle this by hand — the way out for a session that came back but never
 * finished marking: a scan that produced no attempts, a paper lesson somebody
 * marked off-screen, every question voided as unmarkable. `abandoned` is not
 * legal from any of those states, so the stuck-session panel links here rather
 * than offering a verb the server would refuse.
 *
 * THREE WRITES, ONE ACT:
 *
 *  1. `graded`, flagged `settle` and stamped with the teacher who settled it.
 *     A hand-settle carries no verdicts; the stamp is its whole record.
 *  2. The reason, as a teacher note. It is the only half the CHILD ever reads
 *     — `RecordTeacherNote` puts it on the agenda's "Notes for you" and the
 *     student panel.
 *  3. `outcome_recorded`. Grading and stopping there would have moved the
 *     problem rather than solved it — the session would sit at `graded`, still
 *     open, still on the stuck list.
 *
 * WHY THE NOTE IS SECOND, not first. The instinct is to put the why on record
 * before anything moves. But the write that acts on this child is the GRADE,
 * and the grade can refuse — an all-voided sheet, a session still waiting on a
 * person. Note-first meant the child read a sentence about a settlement that
 * then did not happen, while the work stayed at `submitted`: a false sentence
 * to a child, which this house forbids more strongly than it demands
 * earliness. Second still puts it ahead of everything the principle protects —
 * ahead of `outcome_recorded`, ahead of the printed receipt, ahead of anything
 * that reaches their day.
 *
 * `duplicate` and `already_settled` are SUCCESS here: they say the half in
 * question was already on record, which is the state this form is trying to
 * reach. Anything else stops the sequence and is reported as what it is. A
 * settle that got partway is never announced as a settle.
 */
function SettleByHand({ sessionId, learnerId, learnerName, currentPercent, onSettled }) {
  const schoolApi = useSchoolApi();
  const { pickerOpen } = useTeacherProfile();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [markRecorded, setMarkRecorded] = useState(false);
  const [deliveredNote, setDeliveredNote] = useState(null);
  const opener = useRef(null);
  const noteInput = useRef(null);
  const previewHeading = useRef(null);
  const failure = useRef(null);
  const returnToDraft = useRef(false);
  const { run, errors } = useTeacherWrite({ panel: 'session-settle' });
  const key = `settle:${sessionId}`;
  const error = errors[key];
  const alreadyMarked = Number.isFinite(currentPercent);
  const note = deliveredNote ?? reason.trim();
  useLayoutEffect(() => {
    if (open && preview) previewHeading.current?.focus({ preventScroll: true });
    else if (open && returnToDraft.current) {
      returnToDraft.current = false;
      noteInput.current?.focus();
    }
  }, [open, preview]);
  useLayoutEffect(() => {
    if (open && preview && !saving && error) failure.current?.focus({ preventScroll: true });
  }, [open, preview, saving, error]);

  const settle = async () => {
    if (saving || completed || !note || !preview) return;
    setSaving(true);
    try {
      await run(key, async ({ actorId }) => {
        const graded = await schoolApi.gradeSession(sessionId, {
          gradedBy: actorId, settle: true, settledBy: actorId,
        });
        if (!MARKED_OUTCOMES.has(graded.data?.status)) {
          return { ok: false, status: graded.status, data: { error:
            `Nothing was changed — the marking didn’t go through: ${saidBy(graded, 'that work could not be marked')}` } };
        }
        setMarkRecorded(true);
        if (deliveredNote == null) {
          const delivered = await schoolApi.postTeacherNote({ learnerId, note, from: actorId });
          if (!delivered.ok) {
            return { ...delivered, data: { error:
              `The mark is recorded, but the note could not be sent: ${saidBy(delivered, 'try sending it again')}` } };
          }
          setDeliveredNote(note);
        }
        const closed = await schoolApi.closeSession(sessionId, {});
        if (!SETTLED_OUTCOMES.has(closed.data?.status)) {
          return { ok: false, status: closed.status, data: { error:
            `Couldn’t close the lesson. ${saidBy(closed, 'Try settling again to finish.')}` } };
        }
        return { ok: true, status: closed.status, data: closed.data };
      }, {
        awaitClaim: true,
        onSuccess: data => {
          setCompleted(true);
          setOpen(false);
          onSettled?.(data);
        },
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="teacher-panel">
      <h3 className="teacher-panel__title">Settle this by hand</h3>
      <p>This lesson came back but never finished marking. Record what it earned and close it out.</p>
      <SchoolButton ref={opener} variant="secondary" density="compact" disabled={completed}
        onClick={() => { setPreview(deliveredNote != null); setOpen(true); }}>
        {deliveredNote == null ? 'Review settlement' : 'Resume settlement'}
      </SchoolButton>
      {open && (
        <SchoolDialogFrame title="Settle this by hand" description={learnerName} closeLabel={markRecorded ? 'Close' : 'Cancel'}
          className="teacher-course-editor teacher-grade-editor" onClose={() => setOpen(false)}
          returnFocusRef={opener} active={!pickerOpen} closeDisabled={saving}
          feedback={saving && !pickerOpen ? 'Settling the lesson…' : undefined}
          actions={<>
            {preview && deliveredNote == null && <SchoolButton variant="secondary" disabled={saving} onClick={() => {
              returnToDraft.current = true;
              setPreview(false);
            }}>Edit note</SchoolButton>}
            <SchoolButton variant="primary" disabled={saving || !note} onClick={preview ? settle : () => setPreview(true)}>
              {saving ? 'Settling…' : preview ? (errors[key] ? 'Try settling again' : 'Settle it') : 'Preview settlement'}
            </SchoolButton>
          </>}>
          {preview ? (
            <section className="teacher-grade-editor__preview" aria-label="Settlement preview">
              {!saving && error ? (
                <div className="teacher-settlement-alert" ref={failure} role="alert" tabIndex={-1}>
                  <strong>{markRecorded ? 'Lesson marked. Settlement incomplete.' : 'Settlement incomplete'}</strong>
                  <p>{error}</p>
                </div>
              ) : <h3 ref={previewHeading} tabIndex={-1}>Settlement preview</h3>}
              {!markRecorded && <p>{alreadyMarked ? `The ${Math.round(currentPercent)}% already on record stands.`
                : 'The recorded answers will determine the score.'}</p>}
              <p className="teacher-grade-editor__reason">
                <strong>{deliveredNote == null ? `${learnerName} gets your note` : `Note sent to ${learnerName}`}</strong>
                {note}
              </p>
              {!error && <p>The lesson result will be recorded. School will try to print a receipt.</p>}
            </section>
          ) : (
            <div className="teacher-grade-editor__fields">
              <label>Note to {learnerName}
                <textarea ref={noteInput} rows={3} maxLength={240} value={reason} placeholder="Explain what happened."
                  onChange={event => setReason(event.target.value)} />
              </label>
            </div>
          )}
        </SchoolDialogFrame>
      )}
    </section>
  );
}

function ArtifactReprint({ artifactId, kind = 'worksheet', lessonTitle, onPrinted }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const { pickerOpen } = useTeacherProfile();
  const [preview, setPreview] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState(null);
  const [operation, setOperation] = useState(null);
  const [printed, setPrinted] = useState(false);
  const opener = useRef(null);
  const ready = useRef(null);
  const failure = useRef(null);
  const { run, errors } = useTeacherWrite({ panel: 'artifact-reprint' });
  const key = `reprint:${artifactId}`;
  const receipt = kind === 'result-receipt' || kind === 'result-correction';
  const label = receipt ? 'Result receipt' : 'Worksheet';
  const error = errors[key];
  useLayoutEffect(() => {
    if (idempotencyKey && !operation) (error ? failure : ready).current?.focus({ preventScroll: true });
  }, [idempotencyKey, operation, preview, error]);
  const close = () => { setPreview(null); setIdempotencyKey(null); };
  const submit = async (requestKey, apply) => {
    if (operation) return;
    setOperation(apply ? 'print' : 'preview');
    try {
      await run(key, ({ actorId }) => teacherWorkspaceApi.reprintArtifact(artifactId,
        { reprintedBy: actorId, apply }, requestKey), {
        awaitClaim: true,
        onSuccess: data => {
          if (!apply) {
            setPreview(data);
            return;
          }
          close();
          setPrinted(true);
          onPrinted?.();
        },
      });
    } finally {
      setOperation(null);
    }
  };
  const open = () => {
    const requestKey = newIdempotencyKey(key);
    setPrinted(false);
    setIdempotencyKey(requestKey);
    submit(requestKey, false);
  };
  return (
    <>
      <SchoolButton ref={opener} variant="secondary" density="compact" type="button" onClick={open}>Print another copy…</SchoolButton>
      {printed && <span className="teacher-reprint-status" role="status">Copy sent to the printer.</span>}
      {idempotencyKey && (
        <SchoolDialogFrame title={`Print another ${label.toLowerCase()}`} description={lessonTitle} closeLabel="Cancel"
          className="teacher-course-editor teacher-reprint-dialog" onClose={close} returnFocusRef={opener}
          active={!pickerOpen} closeDisabled={Boolean(operation)}
          feedback={pickerOpen ? undefined : operation === 'print' ? 'Sending a copy to the printer…'
            : operation === 'preview' ? 'Checking the issued file…' : undefined}
          actions={<SchoolButton variant="primary" disabled={Boolean(operation)} onClick={() => submit(idempotencyKey, Boolean(preview))}>
            {operation === 'print' ? 'Printing…' : operation === 'preview' ? 'Checking…'
              : preview ? (error ? 'Try printing again' : 'Print now') : 'Check file again'}
          </SchoolButton>}>
          {preview && !error && operation !== 'print' && (
            <p ref={ready} tabIndex={-1} className="teacher-reprint-dialog__ready">
              {receipt ? 'Prints one copy of the saved receipt.' : 'Prints one copy of the issued worksheet.'}
            </p>
          )}
          {!operation && error && <p ref={failure} tabIndex={-1} className="teacher-panel__error" role="alert">{error}</p>}
        </SchoolDialogFrame>
      )}
    </>
  );
}

/**
 * The child's sheet as it came back, marked. Two steps on purpose: fetch the
 * PDF first, then a link — opening a tab after an async fetch is what popup
 * blockers refuse.
 */
// The states a sheet carries marks in (sessionEvents TRANSITIONS: graded and
// everything after it). An allowlist, not "anything past issued": submitted is
// handed in but unmarked, abandoned/failed never came back, and a state added
// later stays hidden until someone decides it has marks.
const MARKED_SHEET_STATES = new Set(['graded', 'outcome_recorded', 'remediation_opened', 'rewarded']);

// The postview route's own error text names entity ids (EntityNotFoundError
// and friends); a teacher reads a sentence instead. Statuses not listed keep
// useTeacherWrite's default handling.
const MARKED_SHEET_ERRORS = {
  404: 'This sheet is no longer on file.',
  400: "This sheet can't be drawn with marks.",
  501: "Marked sheets aren't set up on this install.",
};

function MarkedSheet({ artifactId }) {
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const actorId = useTeacherProfile().currentTeacher?.id ?? null;
  const [url, setUrl] = useState(null);
  const { run, busy, errors } = useTeacherWrite({ panel: 'artifact-postview' });
  const key = `postview:${artifactId}`;
  // The read owns its URL even if useTeacherWrite suppresses its success
  // callback after exit or a teacher change. Each scope has its own lifetime.
  const lifetimeRef = useRef(null);
  useEffect(() => {
    const lifetime = { active: true, url: null };
    lifetimeRef.current = lifetime;
    setUrl(null);
    return () => {
      lifetime.active = false;
      if (lifetime.url) URL.revokeObjectURL?.(lifetime.url);
      lifetime.url = null;
    };
  }, [artifactId, actorId, teacherWorkspaceApi]);
  if (url) return <a href={url} target="_blank" rel="noreferrer">Open the marked sheet (PDF)</a>;
  const fetchSheet = async ({ actorId: requestedActor }) => {
    const lifetime = lifetimeRef.current;
    const response = await teacherWorkspaceApi.artifactPostview(artifactId, requestedActor);
    const copy = !response.ok && MARKED_SHEET_ERRORS[response.status];
    if (!response.ok) return copy ? { ...response, data: { error: copy } } : response;
    const next = URL.createObjectURL(response.data);
    if (!lifetime?.active) {
      URL.revokeObjectURL?.(next);
      return { ...response, data: null };
    }
    if (lifetime.url) URL.revokeObjectURL?.(lifetime.url);
    lifetime.url = next;
    return { ...response, data: { url: next, lifetime } };
  };
  const opened = (sheet) => {
    if (!sheet?.lifetime.active || sheet.lifetime !== lifetimeRef.current) return;
    setUrl(sheet.url);
    teacherLog.nav('postview-open', { artifactId });
  };
  return <>
    <SchoolButton variant="plain" type="button" disabled={busy === key} onClick={() => run(key, fetchSheet, { onSuccess: opened })}>
      See the marked sheet
    </SchoolButton>
    {errors[key] && <span className="teacher-panel__error">{errors[key]}</span>}
  </>;
}

export function SessionInspector({ learnerId, sessionId, kids, onBack, backLabel = 'Back' }) {
  const schoolApi = useSchoolApi();
  const teacherWorkspaceApi = useTeacherWorkspaceApi();
  const [result, setResult] = useState({ state: 'loading', session: null, ownerId: learnerId });
  const [attempt, setAttempt] = useState(0);
  const [settlementNotice, setSettlementNotice] = useState(null);
  const settlementStatus = useRef(null);
  useLayoutEffect(() => {
    if (settlementNotice) settlementStatus.current?.focus({ preventScroll: true });
  }, [settlementNotice]);
  const settlementFinished = data => {
    setSettlementNotice(data?.printed === false ? 'Lesson settled. The printer did not produce a receipt.'
      : data?.printed === true ? 'Lesson settled. Receipt sent to the printer.' : 'Lesson settled.');
    setAttempt(value => value + 1);
  };
  useEffect(() => {
    let alive = true;
    const load = async () => {
      // Reaching the teacher surface is the read boundary for now. History
      // must not be blocked by the future login wrapper or make a user claim
      // just to see an already-issued session.
      const dedicated = await teacherWorkspaceApi.session(sessionId);
      if (dedicated.ok) return { state: 'ok', session: dedicated.data, ownerId: dedicated.data?.state?.learnerId ?? dedicated.data?.learnerId ?? learnerId };
      if (dedicated.status !== 404) return { state: 'error', session: null, ownerId: learnerId };
      const candidates = learnerId ? kids.filter((kid) => kid.id === learnerId) : kids;
      const rows = await Promise.all(candidates.map(async (kid) => ({ kid, response: await schoolApi.learnerSessions(kid.id) })));
      for (const { kid, response } of rows) {
        const session = (response.data?.sessions ?? []).find((item) => sessionIdOf(item) === sessionId);
        if (session) return { state: 'ok', session, ownerId: kid.id };
      }
      const unavailable = rows.length && rows.every(({ response }) => response.status === 404);
      return { state: unavailable ? 'unavailable' : 'empty', session: null, ownerId: learnerId };
    };
    load().then((next) => {
      if (!alive) return;
      setResult(next);
    }).catch(() => alive && setResult({ state: 'error', session: null, ownerId: learnerId }));
    return () => { alive = false; };
  }, [learnerId, sessionId, kids, attempt, teacherWorkspaceApi, schoolApi]);

  const session = result.session;
  const sessionState = session?.schema?.startsWith('school.teacher-session/') ? session.state : session;
  const machineGrade = session?.scores?.machine?.percent ?? sessionState?.machineGrade?.percent ?? sessionState?.gradedPercent ?? sessionState?.percent ?? null;
  const effectiveGrade = session?.scores?.effective?.percent ?? sessionState?.effectiveGrade?.percent ?? sessionState?.gradedPercent ?? sessionState?.percent ?? null;
  const scoreCorrected = Number.isFinite(machineGrade) && Number.isFinite(effectiveGrade)
    && Math.round(machineGrade) !== Math.round(effectiveGrade);
  const gradeAdjustments = sessionState?.gradeAdjustments ?? [];
  const presentation = presentSessionState(sessionState);
  const capabilities = session?.capabilities ?? {};
  // OFFERED ONLY WHILE THE SERVER CAN HONOUR IT — once, and never again.
  //
  // `OpenRemediation` returns `already_opened` for any session that has one,
  // live or abandoned (`OpenRemediation.mjs:57-66`), and the route answers it
  // at HTTP 201 — which `useTeacherWrite` reads as a save. A button offered
  // past this point reports success, creates nothing, and tells a parent a
  // fresh sheet is waiting when the only sheet is a dead one.
  //
  // A retake that is abandoned or never scanned therefore strands the parent
  // session at `remediation_opened` with no second try available. That gap is
  // real and is filed as a known residual (audit A10, `teacher.md` §16): the
  // domain has no edge out of `remediation_opened` — see `TRANSITIONS` in
  // `sessionEvents.mjs`, which the datastore enforces on append — so closing
  // it means changing the transition table and deciding how `variant` cycles
  // across a second one. Neither is this component's call. Until then the
  // console does not offer a move the domain refuses.
  const canOfferRetake = !presentation.useExistingSheet && (capabilities.offerRetake
    ?? (sessionState?.outcome?.result === 'needs_remediation' && !sessionState?.remediation));
  const canCorrectGrade = capabilities.gradeCorrection
    ?? Boolean(session?.scores?.machine ?? sessionState?.machineGrade);
  const canPreviewLaunch = capabilities.launchPreview
    ?? Boolean((session?.taxonomy?.subject ?? sessionState?.subject) && sessionState?.terminal !== true);
  const hasCompanionRecovery = capabilities.companionRecovery ?? false;
  // No learner, no settle: the reason is delivered TO a child by name, and a
  // form that cannot name one would write a note nobody receives.
  const settleLearnerId = result.ownerId ?? learnerId ?? null;
  const canSettleByHand = Boolean(settleLearnerId) && (capabilities.manualSettlement
    ?? (SETTLEABLE_STATES.has(sessionState?.state) && sessionState?.terminal !== true && !presentation.complete));
  const { run, busy, errors } = useTeacherWrite({ panel: 'session-retake' });
  // Who did each lifecycle step: a child by the roster's name, a grown-up by
  // the teacher roster's — never the raw id when either knows it.
  const actorName = useActorName();
  const eventActor = (id) => (id ? kids.find((kid) => kid.id === id)?.name ?? actorName(id) : '');
  const offerRetake = () => run(sessionId, ({ actorId }) => schoolApi.offerRetake(sessionId, {
    openedBy: actorId,
  }), { onSuccess: () => setAttempt((n) => n + 1) });
  const ownerName = kids.find((kid) => kid.id === result.ownerId)?.name ?? result.ownerId;
  const events = useMemo(() => session?.events ?? sessionState?.events ?? sessionState?.history ?? [], [session, sessionState]);
  const updatedAt = dateOf(session) ?? session?.updatedAt ?? events.at(-1)?.at ?? null;
  const previewSubject = session?.taxonomy?.subject ?? sessionState?.subject ?? null;
  // The study day a reassign should open on. `updatedAt` is last ACTIVITY —
  // a lesson rescanned on Friday would file Monday's work under Friday — so
  // the fallback is when the session was opened, and with neither, no day.
  const createdAt = events.find((event) => event.type === 'created')?.at ?? null;
  const sessionDay = sessionState?.studyDay
    ?? (createdAt && !Number.isNaN(Date.parse(createdAt)) ? localDay(new Date(createdAt)) : null);
  const companionHelp = hasCompanionRecovery && (
    <details className="teacher-panel teacher-fold teacher-troubleshoot">
      <summary><h3 className="teacher-panel__title">{presentation.useExistingSheet ? 'Help with the finish code' : 'Troubleshoot this lesson'}</h3><span>Read-along recovery</span></summary>
      <CompanionFinishCode sessionId={sessionId} embedded />
    </details>
  );

  return (
    <SchoolActivityFrame className="teacher-session-inspector" header={
      <header className="school-activity__header teacher-session-heading">
        <SchoolButton variant="plain" type="button" className="teacher-back" onClick={onBack}>← {backLabel}</SchoolButton>
        <div className="teacher-session-heading__identity">
          {session ? <LessonIdentity subject={session?.taxonomy?.subject} courseTitle={session?.taxonomy?.courseTitle}
            moduleTitle={session?.taxonomy?.moduleTitle} lessonTitle={session?.taxonomy?.lessonTitle ?? sessionState?.title}
            posterUrl={session?.taxonomy?.posterUrl} heading /> : <h2 className="school-activity__title">Lesson record</h2>}
          {ownerName && <p>{ownerName}’s lesson record</p>}
        </div>
      </header>
    }>
      {settlementNotice && <p ref={settlementStatus} role="status" tabIndex={-1} className="teacher-action-receipt">{settlementNotice}</p>}
      {result.state === 'loading' && <div className="teacher-panel__skeleton" aria-label="Loading session" />}
      {result.state === 'error' && <p className="teacher-panel__error">Couldn’t load this session. <SchoolButton variant="plain" type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</SchoolButton></p>}
      {result.state === 'empty' && <CapabilityNotice>This session is not present in the available learner-history window. A dedicated session read endpoint is required to inspect older records.</CapabilityNotice>}
      {result.state === 'unavailable' && <CapabilityNotice>Session inspection is not enabled on this install.</CapabilityNotice>}
      {session && (
        <>
          <section className={`teacher-panel teacher-session-summary teacher-session-summary--${presentation.tone}`}>
            <h3 className="teacher-panel__title">Status</h3>
            <div className="teacher-session-status">
              <div className="teacher-session-status__verdict">
                <strong>{presentation.label}</strong>
                <p>{presentation.description}</p>
              </div>
              <dl className="teacher-session-status__facts">
                {typeof effectiveGrade === 'number' && <div><dt>Score</dt><dd>{Math.round(effectiveGrade)}%
                  {scoreCorrected
                    && <em>corrected from {Math.round(machineGrade)}%</em>}</dd></div>}
                {humanDateTime(updatedAt) && <div><dt>Last activity</dt><dd>{humanDateTime(updatedAt)}</dd></div>}
              </dl>
            </div>
            {presentation.useExistingSheet && companionHelp}
            <div className="teacher-action-row">
              {canOfferRetake && <SchoolButton variant="primary" density="compact" type="button" disabled={busy === sessionId}
                onClick={offerRetake}>{presentation.retakeLabel ?? 'Offer another try'}</SchoolButton>}
              {canPreviewLaunch && <LaunchPreviewAction learnerId={settleLearnerId} subject={previewSubject} />}
              {canCorrectGrade && <GradeCorrection sessionId={sessionId} revision={session?.revision} currentPercent={effectiveGrade}
                items={session?.reviewEvidence ?? []} onApplied={() => setAttempt((n) => n + 1)}
                primary={!canOfferRetake && !presentation.useExistingSheet} />}
            </div>
            {(result.ownerId ?? learnerId) && (
              <details className="teacher-session-more-actions">
                <summary>More actions</summary>
                {/* Each lands on the child's Operations page with its repair
                    preselected: the lesson for credit, the day for a reassign. */}
                <a href={teacherLearnerOpsPath(result.ownerId ?? learnerId, { unit: sessionState?.unitId ?? null })}>
                  Give credit for work completed offline →
                </a>
                <a href={teacherLearnerOpsPath(result.ownerId ?? learnerId, { day: sessionDay })}>
                  This was another child’s work →
                </a>
              </details>
            )}
            {errors[sessionId] && <p className="teacher-panel__error">{errors[sessionId]}</p>}
          </section>
          {/* Below the repair a teacher came for, never above it: settling
              stuck bookkeeping is the exception path. Shown only where it
              means anything — a session that came back and has not finished.
              Earlier states are abandoned, not settled, and the stuck-session
              panel routes those elsewhere; a terminal one is already done.
              Nothing at all rather than a disabled button (UX audit IA4). */}
          {canSettleByHand && (
            <SettleByHand sessionId={sessionId} learnerId={settleLearnerId}
              learnerName={ownerName} currentPercent={effectiveGrade}
              onSettled={settlementFinished} />
          )}
          {/* Answers still waiting for a mark: the server would refuse the
              settle as `awaiting_review`, so the read model
              withholds it and this says where the work actually is. */}
          {!canSettleByHand && (capabilities.pendingReview ?? 0) > 0 && (
            <CapabilityNotice>
              {capabilities.pendingReview} answer{capabilities.pendingReview === 1 ? ' is' : 's are'} waiting for your mark.{' '}
              <a href={`${teacherBaseFor(globalThis.location?.pathname ?? '')}/queue`}>Mark {capabilities.pendingReview === 1 ? 'it' : 'them'} in the action queue →</a>
            </CapabilityNotice>
          )}
          {/* The escape hatch for a required read-along that will not play.
              The read model exposes the capability only for lessons whose
              companion is required, so unrelated sessions do not advertise
              a recovery tool that cannot help them. It shows nothing until
              the teacher opens the fold. */}
          {!presentation.useExistingSheet && companionHelp}
          {(session?.assignment || session?.assessment?.items?.length > 0) && (
            <section className="teacher-panel">
              <h3 className="teacher-panel__title">Questions and answers</h3>
              {session.assignment?.createdAt && (
                <p className="teacher-muted">Worksheet issued {humanDateTime(session.assignment.createdAt) ?? 'at session start'}.</p>
              )}
              {scoreCorrected && session.assessment?.items?.length > 0 && (
                <p className="teacher-muted">These marks show the recorded answer evidence. The score above includes corrections.</p>
              )}
              <GradedWorksheet assignment={session.assignment} assessment={session.assessment} recorded={scoreCorrected} />
            </section>
          )}
          {session?.answerSheets?.length > 0 && (
            <details className="teacher-panel teacher-fold">
              <summary><h3 className="teacher-panel__title">Answer card</h3><span>Bubble-sheet capacity and mapping</span></summary>
              {session.answerSheets.map((card) => <dl className="teacher-answer-sheet" key={card.cardId}><div><dt>Student No.</dt><dd>{card.studentNumber}</dd></div><div><dt>Mapped learner</dt><dd>{card.mappedLearnerId ?? 'Unmapped'}</dd></div><div><dt>Capacity</dt><dd>{card.usedRows} of {card.capacity} rows used</dd></div><div><dt>Remaining</dt><dd>{card.remainingContiguousSlots} contiguous slots · next row {card.nextRow ?? 'full'}</dd></div>{card.warnings?.map((warning) => <p role="alert" key={warning}>{warning}</p>)}</dl>)}
            </details>
          )}
          {session?.artifacts?.length > 0 && <section className="teacher-panel teacher-session-materials">
            <h3 className="teacher-panel__title">Issued materials and results</h3>
            <p className="teacher-muted">These are the paper records from this lesson.</p>
            <div className="teacher-session-materials__cards">{session.artifacts.map((artifact) => (
              <IssuedArtifactCard
                key={artifact.artifactId}
                artifact={artifact}
                lessonTitle={session.taxonomy?.lessonTitle ?? session.assignment?.title ?? 'Lesson'}
                // The read model says which paper the server will reprint;
                // offering any other is a button that only ever refuses.
                action={<>
                  {artifact.reprintable === true
                    && <ArtifactReprint artifactId={artifact.artifactId} kind={artifact.kind}
                      lessonTitle={session.taxonomy?.lessonTitle ?? session.assignment?.title} onPrinted={() => setAttempt((n) => n + 1)} />}
                  {/* The marked sheet exists only once the work has been marked
                      (MARKED_SHEET_STATES), and only for the child's own sheet — a receipt is the
                      result, not the work, and a sheet with no bytes on file
                      cannot be drawn on. */}
                  {artifact.role !== 'result-receipt' && artifact.availability !== 'unavailable'
                    && MARKED_SHEET_STATES.has(sessionState?.state)
                    && <MarkedSheet artifactId={artifact.artifactId} />}
                </>}
              />
            ))}</div>
          </section>}
          {gradeAdjustments.length > 0 && (
            <section className="teacher-panel">
              <h3 className="teacher-panel__title">Grade corrections</h3>
              <ol className="teacher-event-list">
                {gradeAdjustments.map(adjustment => (
                  <li key={adjustment.adjustmentId}>
                    <strong>{adjustment.percent == null ? 'Evidence correction' : `${adjustment.percent}% correction`}</strong>
                    {adjustment.retractionReason ? <dl className="teacher-grade-editor__reasons">
                      <div><dt>Original reason</dt><dd>{adjustment.reason}</dd></div>
                      <div><dt>Retraction reason</dt><dd>{adjustment.retractionReason}</dd></div>
                    </dl> : <span>{adjustment.reason}</span>}
                    <small>{actorName(adjustment.adjustedBy)}{adjustment.at ? ` · ${humanDateTime(adjustment.at)}` : ''}</small>
                    <GradeAdjustmentRetraction sessionId={sessionId} adjustment={adjustment} revision={session.revision}
                      onApplied={() => setAttempt(n => n + 1)} />
                  </li>
                ))}
              </ol>
            </section>
          )}
          <details className="teacher-panel teacher-fold">
            <summary><h3 className="teacher-panel__title">Activity history</h3><span>{events.length} recorded step{events.length === 1 ? '' : 's'}</span></summary>
            {events.length ? <ol className="teacher-event-list">{events.map((event, index) => <li key={event.id ?? `${event.type}:${index}`}><strong>{labelize(event.type ?? event.kind)}</strong><span>{humanDateTime(event.at) ?? ''}</span><small>{eventActor(event.by ?? event.actorId ?? event.gradedBy)}</small></li>)}</ol> : <p className="teacher-panel__empty">Detailed lifecycle events require the session-detail read model.</p>}
          </details>
        </>
      )}
    </SchoolActivityFrame>
  );
}
