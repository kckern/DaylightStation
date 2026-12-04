import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { SchoolSurfaceProvider } from '../portal/SchoolSurface.jsx';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * TeacherConsole — a route-driven adult operations workspace.
 *
 * The shell keeps household triage and learner context persistent on a desk,
 * while the same information architecture becomes ordinary stacked screens
 * on a phone. Business actions remain in the existing panels and all writes
 * continue through useTeacherWrite/TeacherGate.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ProfilePicker from "../../../../../frontend/src/lib/identity/ProfilePicker.jsx";
import ProfileAvatar from "../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import LogBookSheet from "./panels/LogBookSheet.jsx";
import { TeacherProfileProvider, useTeacherProfile } from "./TeacherProfileContext.jsx";

import { teacherLog } from "./teacherLog.js";
import { useBacklog } from "./useBacklog.js";
import {
  consoleLinkTarget, parseTeacherPath, teacherDayPath, teacherLearnerPath, teacherSectionPath, teacherSessionPath,
} from "./teacherUrl.js";
import { humanDate, localDay } from "./teacherDates.js";
import TabErrorBoundary from "./TabErrorBoundary.jsx";
import {
  CurriculumView, DashboardView, OperationsView, QueueView, SessionInspector, CoinsRosterView,
} from "./WorkspaceViews.jsx";
import LearnerPage, { LEARNER_FOLDS } from "./LearnerPage.jsx";

/** Old learner tab sections that are folds now; their path becomes the day. */
const FOLD_SECTIONS = new Set(LEARNER_FOLDS.map((fold) => fold.id));
import "./Teacher.scss";

// `short` is the phone tab label — a truthful abbreviation of the SAME word,
// never a different one ('Courses' for Curriculum collided with the student
// Courses tab; UX audit F26).
// Three sections (owner ruling 2026-10-29): Home carries the action queue's
// counts ("Needs you") and each child's coins; Manage is curriculum and
// enrollment; Fix is every repair. The queue and coins-roster pages keep their
// URLs — Home links into them — but are no longer places to navigate to.
// Ids are the URL segments, kept so bookmarks still land.
const GLOBAL_NAV = [
  { id: 'dashboard', label: 'Home', short: 'Home' },
  { id: 'curriculum', label: 'Manage', short: 'Manage' },
  { id: 'operations', label: 'Fix', short: 'Fix' },
];
/** The top bar's name for every section page, the off-menu ones included. */
const SECTION_LABEL = { ...Object.fromEntries(GLOBAL_NAV.map((item) => [item.id, item.label])), queue: 'Action queue', coins: 'Coins' };
/** The phone layout's breakpoint (`Teacher.scss`): the rail becomes a drawer. */
const PHONE_QUERY = '(max-width: 760px)';

function TeacherShell({ PianoProgramsPanel }) {
  const schoolApi = useSchoolApi();
  const {
    status, configured, teachers, currentTeacher, claim, release,
    pickerOpen, openPicker, closePicker,
  } = useTeacherProfile();
  const initial = useMemo(() => parseTeacherPath(window.location.pathname), []);
  const [route, setRoute] = useState(initial);
  const [kids, setKids] = useState([]);
  // One count for the rail badge, the phone tab bar and the dashboard strip;
  // the queue's panels call `backlog.refresh` when the teacher acts.
  const backlog = useBacklog();
  const [shellWarnings, setShellWarnings] = useState({ roster: false });
  const [railOpen, setRailOpen] = useState(false);
  const [logBookOpen, setLogBookOpen] = useState(false);
  // Where focus goes when "Log a book" closes: the control that opened it,
  // or, from the phone rail (closed off-screen by then), the menu button.
  const logBookOpenerRef = useRef(null);
  const menuRef = useRef(null);
  const railRef = useRef(null);
  const mainRef = useRef(null);
  const closeRail = useCallback(() => {
    setRailOpen(false);
    menuRef.current?.focus();
  }, []);
  useEffect(() => {
    if (railOpen) railRef.current?.querySelector('button')?.focus();
  }, [railOpen]);
  // An action, not a section: it opens over whatever page is showing. The
  // phone rail (and its scrim) sit above the sheet, so it closes first.
  const openLogBook = (event) => {
    const fromRail = event.currentTarget.dataset.from === 'rail';
    const phone = typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
    logBookOpenerRef.current = fromRail && phone && menuRef.current ? menuRef.current : event.currentTarget;
    setRailOpen(false);
    setLogBookOpen(true);
    teacherLog.nav('log-book', { from: event.currentTarget.dataset.from });
  };

  const navigate = useCallback((path, replace = false) => {
    const before = { pathname: window.location.pathname, search: window.location.search };
    if (`${before.pathname}${before.search}${window.location.hash}` !== path) window.history[replace ? 'replaceState' : 'pushState']({}, '', path);
    const target = new URL(path, window.location.origin);
    // Same page, different query (`?reading=`, `?open=`): the route below does
    // not change, so nothing re-renders. Views that keep query state already
    // resync on popstate, so tell them. The shell's own popstate listener
    // re-parses the same pathname and sets an equivalent route — harmless.
    if (target.pathname === before.pathname && target.search !== before.search) {
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    const next = parseTeacherPath(target.pathname);
    setRoute(next);
    setRailOpen(false);
    // A new page starts at its top; a replace (a canonicalized URL) does not move.
    if (!replace && mainRef.current) {
      mainRef.current.scrollTop = 0;
      if (menuRef.current?.offsetWidth && railRef.current?.contains(document.activeElement)) {
        mainRef.current.focus({ preventScroll: true });
      }
    }
    teacherLog.nav('workspace', { kind: next.kind, section: next.section, learnerId: next.learnerId, sessionId: next.sessionId });
  }, []);

  // One delegated handler for every console link (see `consoleLinkTarget`).
  const onLinkClick = useCallback((event) => {
    const path = consoleLinkTarget(event);
    if (!path) return;
    event.preventDefault();
    navigate(path);
  }, [navigate]);

  useEffect(() => {
    teacherLog.nav('mounted', { kind: initial.kind, section: initial.section, learnerId: initial.learnerId });
    let alive = true;
    schoolApi.roster().then(({ ok, data }) => {
      if (!alive) return;
      if (ok && Array.isArray(data)) {
        setKids(data);
        setShellWarnings((value) => ({ ...value, roster: false }));
      } else {
        setShellWarnings((value) => ({ ...value, roster: true }));
        teacherLog.fetch('roster-failed', { status: ok ? 200 : 'unavailable' });
      }
    });
    return () => { alive = false; };
  }, [initial, schoolApi]);

  useEffect(() => {
    const onPop = () => {
      setRoute(parseTeacherPath(window.location.pathname));
      setRailOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    // `/students/:id/overview` is a retired alias of the Day record (trim
    // 5.6) — canonicalize the bookmark to the bare learner path (the Day
    // record) instead of rendering a second view at the old URL.
    if (route.kind === 'learner' && route.section === 'overview' && route.learnerId) {
      navigate(`${route.base}/students/${encodeURIComponent(route.learnerId)}`, true);
    }
  }, [route, navigate]);

  const learner = kids.find((kid) => kid.id === route.learnerId) ?? null;
  const context = learner?.name ?? SECTION_LABEL[route.section] ?? (route.kind === 'not-found' ? 'Page not found' : route.kind === 'learner' ? 'Student record' : 'Session');
  const goGlobal = (section) => navigate(teacherSectionPath(section, route.base));
  const goLearner = (learnerId, section = 'day', detail = null) => navigate(teacherLearnerPath(learnerId, section, detail, route.base));
  const goSession = (sessionId, origin = {}) => navigate(teacherSessionPath(route.learnerId, sessionId, route.base, origin));
  const studyDay = route.studyDay ?? localDay();
  // Stepping the day keeps the child's page as it was: the open fold and a
  // Fix fold's repair context ride along on the new day's path.
  const PAGE_PARAMS = ['fold', 'reason', 'subject', 'unit', 'day'];
  const goDay = (nextDay) => {
    const kept = new URLSearchParams();
    const current = new URLSearchParams(window.location.search);
    PAGE_PARAMS.forEach((key) => { if (current.get(key)) kept.set(key, current.get(key)); });
    const search = kept.toString();
    navigate(`${teacherDayPath(route.learnerId, nextDay, route.base)}${search ? `?${search}` : ''}`);
  };

  if (status !== 'ready') return (
    <div className="teacher-console-page">
      <SchoolActivityFrame layout="focus"><p role="status">Loading teacher workspace…</p></SchoolActivityFrame>
    </div>
  );

  const noTeachers = !configured || teachers.length === 0;
  let view;
  if (route.kind === 'not-found') {
    view = <section className="teacher-panel"><h2 className="teacher-panel__title">Page not found</h2><p className="teacher-panel__empty">This teacher-workspace address is not a valid route.</p><SchoolButton variant="plain" type="button" onClick={() => goGlobal('dashboard')}>Return to dashboard</SchoolButton></section>;
  } else if (route.kind === 'session') {
    // Back returns to the view that opened the session (?from=today → the
    // dashboard digest), not always History. The dashboard return carries the
    // learner as `?open=`, so the roster card the lesson came from is open again.
    const origin = new URLSearchParams(window.location.search);
    const from = origin.get('from');
    const originDay = origin.get('studyDay');
    const dashboardBack = () => navigate(`${teacherSectionPath('dashboard', route.base)}${route.learnerId ? `?open=${encodeURIComponent(route.learnerId)}` : ''}`);
    // Where Back goes, by the view that opened the session (`?from=`).
    const ORIGINS = {
      day: /^\d{4}-\d{2}-\d{2}$/.test(originDay ?? '') ? [`Back to ${humanDate(originDay)}`, () => goDay(originDay)] : null,
      today: ['Back to dashboard', dashboardBack],
      queue: ['Back to action queue', () => goGlobal('queue')],
      operations: ['Back to Fix', () => goGlobal('operations')],
    };
    // Own keys only: `?from=constructor` must not reach Object.prototype.
    const [backLabel, onBack] = (Object.hasOwn(ORIGINS, from ?? '') ? ORIGINS[from] : null)
      ?? (route.learnerId ? ['Back to history', () => goLearner(route.learnerId, 'history')] : ['Back to dashboard', dashboardBack]);
    view = <SessionInspector key={route.sessionId} learnerId={route.learnerId} sessionId={route.sessionId} kids={kids}
      backLabel={backLabel} onBack={onBack} />;
  } else if (route.kind === 'learner' && learner) {
    // One page per child (owner ruling 2026-10-29): the day, then folds. A
    // section in the URL opens that fold; opening one writes it back.
    // Keyed by child: another child's page starts with every fold closed.
    // The fold rides in `?fold=` on the day's own path (see LearnerPage).
    view = <LearnerPage key={learner.id} learner={learner} route={route} kids={kids} studyDay={studyDay}
      onChangeStudyDay={goDay}
      onOpenSession={(sessionId) => goSession(sessionId, { from: 'day', studyDay })}
      onOpenSessionFrom={(sessionId, from) => goSession(sessionId, { from })}
      onReplaceUrl={(params) => {
        // A course drill-in (`/courses/:courseId`) keeps its path: rewriting
        // it to the day would drop the course the Courses fold is showing.
        const path = FOLD_SECTIONS.has(route.section) && !route.courseId
          ? teacherDayPath(learner.id, route.studyDay, route.base)
          : window.location.pathname;
        const search = params.toString();
        navigate(`${path}${search ? `?${search}` : ''}`, true);
      }}
      PianoProgramsPanel={PianoProgramsPanel} />;
  } else {
    const views = {
      dashboard: <DashboardView kids={kids} onSelectLearner={(id) => goLearner(id)} backlog={backlog} onOpenQueue={() => goGlobal('queue')} />,
      queue: <QueueView kids={kids} onChanged={backlog.refresh} />,
      curriculum: <CurriculumView kids={kids} courseId={route.courseId} lessonId={route.lessonId} />,
      coins: <CoinsRosterView onSelectLearner={(id) => goLearner(id, 'coins')} />,
      // Keyed by the preselected lesson only: a link with a different `?unit=`
      // is a fresh repair, but picking a child (`?learner=`) must not remount
      // the page and drop a half-filled form.
      operations: <OperationsView key={new URLSearchParams(window.location.search).get('unit') ?? ''} kids={kids} />,
    };
    view = views[route.section] ?? views.dashboard;
  }

  return (
    /* Grown-up admin: dates, bank ids, reasons. Never Hangul. */
    <div className="teacher-console-page" data-ime="off" onClick={onLinkClick}
      onKeyDown={event => {
        if (event.key === 'Escape' && railOpen) { event.stopPropagation(); closeRail(); }
      }}>
      <SchoolActivityFrame className="teacher-console teacher-workspace"
        header={(
          <header className="teacher-console__header teacher-workspace__topbar">
            <SchoolButton variant="plain" type="button" ref={menuRef} className="teacher-workspace__menu" aria-label="Open navigation" aria-controls="teacher-navigation" aria-expanded={railOpen} onClick={() => railOpen ? closeRail() : setRailOpen(true)}>☰</SchoolButton>
            <SchoolButton variant="plain" type="button" className="teacher-workspace__brand" onClick={() => goGlobal('dashboard')}><span>School</span><strong>Teacher</strong></SchoolButton>
            <div className="teacher-workspace__context" title={context}>{context}</div>
            {noTeachers ? (
              <div className="teacher-console__no-teachers">{configured ? 'Configured teachers do not resolve to the roster.' : 'No teachers configured in school.yml.'}</div>
            ) : (
              <div className="teacher-console__identity">
                <SchoolButton variant="plain" type="button" className="teacher-console__chip" onClick={openPicker}
                  data-claimed={Boolean(currentTeacher)} aria-label={currentTeacher ? `Switch teacher, signed in as ${currentTeacher.name}` : 'Choose teacher'}>
                  {currentTeacher ? <><ProfileAvatar id={currentTeacher.id} name={currentTeacher.name} /><span>{currentTeacher.name}</span></> : <span>Teacher tools</span>}
                </SchoolButton>
                {currentTeacher && <SchoolButton variant="plain" type="button" className="teacher-console__sign-out" onClick={release}>Sign out</SchoolButton>}
              </div>
            )}
          </header>
        )}
        navigation={(
          <>
            <aside ref={railRef} id="teacher-navigation" className={`teacher-workspace__rail${railOpen ? ' is-open' : ''}`} aria-label="Teacher workspace navigation">
              <nav className="teacher-workspace__global" aria-label="Workspace">
                {GLOBAL_NAV.map((item) => (
                  <SchoolButton variant="plain" key={item.id} type="button" aria-current={route.kind === 'section' && route.section === item.id ? 'page' : undefined} onClick={() => goGlobal(item.id)}>
                    <span>{item.label}</span>{item.id === 'dashboard' && backlog.total > 0 && <b aria-label={`${backlog.total} items waiting`}>{backlog.total}</b>}
                  </SchoolButton>
                ))}
                <SchoolButton variant="plain" type="button" className="teacher-workspace__log-book" data-from="rail" onClick={openLogBook}>
                  <span>Log a book</span>
                </SchoolButton>
              </nav>
              <div className="teacher-workspace__rail-label">Students</div>
              <nav className="teacher-workspace__students" aria-label="Students">
                {kids.map((kid) => (
                  <SchoolButton variant="plain" key={kid.id} type="button" aria-current={kid.id === route.learnerId ? 'page' : undefined} onClick={() => goLearner(kid.id)}>
                    <ProfileAvatar id={kid.id} name={kid.name} /><span>{kid.name}</span>
                  </SchoolButton>
                ))}
              </nav>
            </aside>
            {railOpen && <SchoolButton variant="plain" type="button" className="teacher-workspace__scrim" aria-label="Close navigation" tabIndex={-1} onClick={closeRail} />}
          </>
        )}
        actions={(
          <nav className="teacher-workspace__mobile-nav" aria-label="Sections">
            {GLOBAL_NAV.map((item) => <SchoolButton variant="plain" key={item.id} type="button" aria-label={item.label} aria-current={route.kind === 'section' && route.section === item.id ? 'page' : undefined} onClick={() => goGlobal(item.id)}>{item.short}{item.id === 'dashboard' && backlog.total > 0 && <b>{backlog.total}</b>}</SchoolButton>)}
            <SchoolButton variant="plain" type="button" data-from="tab-bar" onClick={openLogBook}>Log book</SchoolButton>
          </nav>
        )}
      >
        <div ref={mainRef} className="teacher-workspace__main" tabIndex={-1}>
          {(shellWarnings.roster || backlog.failed) && (
            <div className="teacher-workspace__alerts" role="status">
              {shellWarnings.roster && <span>Student roster unavailable. Navigation may be incomplete.</span>}
              {backlog.failed && <span>Action-queue totals unavailable. Open the queue for item-level status.</span>}
            </div>
          )}
          <main className="teacher-console__body" id="teacher-main">
            {!learner && route.kind === 'learner' ? (
              <section className="teacher-panel"><h2 className="teacher-panel__title">Student not found</h2><p className="teacher-panel__empty">This bookmark names a learner who is no longer on the roster.</p><SchoolButton variant="plain" type="button" onClick={() => goGlobal('dashboard')}>Return to dashboard</SchoolButton></section>
            ) : (
              <TabErrorBoundary tab={route.section} resetKey={`${route.learnerId ?? ''}:${route.sessionId ?? ''}`}>{view}</TabErrorBoundary>
            )}
          </main>
        </div>
      </SchoolActivityFrame>
      <LogBookSheet open={logBookOpen} onClose={() => setLogBookOpen(false)} returnFocusRef={logBookOpenerRef} />
      <ProfilePicker open={pickerOpen} users={teachers} activeId={currentTeacher?.id} onPick={claim} onDismiss={closePicker} timeoutMs={600000} title="Who’s teaching?" />
    </div>
  );
}

export default function TeacherConsole({ PianoProgramsPanel } = {}) {
  return <SchoolSurfaceProvider surfaceId="teacher" density="compact"><TeacherProfileProvider><TeacherShell PianoProgramsPanel={PianoProgramsPanel} /></TeacherProfileProvider></SchoolSurfaceProvider>;
}
