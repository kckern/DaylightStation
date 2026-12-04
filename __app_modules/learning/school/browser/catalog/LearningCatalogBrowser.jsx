import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useSchoolProfile } from "../identity/SchoolProfileContext.jsx";
import { buildVerdictMap, browserModuleAvailable } from "./certification.js";
import EmptyState, { LoadingState } from "../home/EmptyState.jsx";

const MODULE_LABELS = Object.freeze({
  lecture_notes: 'Read', examples: 'Examples', problems: 'Practice',
  flashcards: 'Flashcards', quiz: 'Quiz', learning_probe: 'Learning check',
  activity: 'Activity', tool: 'Tool', custom: 'Interactive',
});

const BROWSE_LABELS = { catalog: 'Catalogs', subject: 'Subjects', course: 'Courses', unit: 'Units', lesson: 'Lessons' };

const CATALOG_LEVELS = [
  ['catalog', 'subjects'], ['subject', 'courses'], ['course', 'units'], ['unit', 'lessons'], ['lesson', null],
];

function restoreTrail(catalogs, address) {
  const trail = [];
  let choices = catalogs;
  for (const [kind, children] of CATALOG_LEVELS) {
    const key = `${kind}Id`;
    const value = choices.find(entry => entry[key] === address[key]);
    if (!value) break;
    trail.push({ kind, value });
    if (children) choices = Array.isArray(value[children]) ? value[children] : [];
  }
  return trail;
}

/**
 * Browse the authored School taxonomy without knowing any subject names.
 * `surfaceId` is this mount's certified surface (SchoolApp resolves it once
 * via surfaceProfile) — null/absent means the profile never resolved, which
 * fails closed: no certification fetch, an empty verdict map, every module
 * launch on this screen refused (moduleLaunchAllowed's own fail-closed rule).
 */
export default function LearningCatalogBrowser({ onLaunch, surfaceId = null, resumeLesson = null, onResume }) {
  const schoolApi = useSchoolApi();
  const { status, currentUser, isGuest } = useSchoolProfile();
  const [catalogs, setCatalogs] = useState(null);
  const [reload, setReload] = useState(0);
  const [path, setPath] = useState([]);
  const [lesson, setLesson] = useState(null);
  const [loadingLesson, setLoadingLesson] = useState(false);
  const [error, setError] = useState(null);
  const retryRef = useRef(null);
  const missingLessonRef = useRef(null);
  const resumeRef = useRef(resumeLesson);
  const lessonHeadingRef = useRef(null);
  const browseHeadingRef = useRef(null);
  const browseChoiceRef = useRef(null);
  const pendingBrowseFocus = useRef(null);
  const readinessRetryRef = useRef(null);
  const firstAvailableRef = useRef(null);
  const restoringReadinessFocus = useRef(false);
  // Certification is scoped to the open lesson and its current screen.
  const [certification, setCertification] = useState(null);
  const currentCertification = certification?.surface === surfaceId ? certification : null;
  const verdictMap = useMemo(() => buildVerdictMap(currentCertification?.rows), [currentCertification]);
  const readiness = surfaceId ? currentCertification?.state ?? 'checking' : 'unavailable';
  const rechecking = readiness === 'checking' && restoringReadinessFocus.current;
  // Certification is fetched fire-and-forget (below) so it never blocks the
  // lesson reader on a slow network. That means requests CAN resolve out of
  // order: open lesson A (slow certification request in flight), navigate to
  // lesson B (its own request, resolves first) — if A's response is applied
  // blindly when it lands, it silently overwrites B's verdicts. Because
  // moduleId is only lesson-scoped (the same generic id, e.g. 'check', is
  // reused across lessons), a stale A-for-B write is a real fail-closed-gate
  // bypass, not just a UI glitch. certRequestRef is a monotonic token: every
  // lesson transition (a new open() or any goTo() away from the open lesson)
  // bumps it, and a certification response is applied only if its own
  // captured token still matches -- otherwise it's silently dropped.
  const certRequestRef = useRef(0);

  const learnerId = currentUser?.id ?? null;
  const openLesson = useCallback(async (trail, value, returning = false) => {
    const [catalog, subject, course, unit] = trail.map(entry => entry.value);
    const address = {
      catalogId: catalog.catalogId, subjectId: subject.subjectId,
      courseId: course.courseId, unitId: unit.unitId, lessonId: value.lessonId,
    };
    setLoadingLesson(`${returning ? 'Returning to' : 'Opening'} ${value.title || 'lesson'}…`);
    setCertification(null);
    const requestToken = ++certRequestRef.current;
    let response;
    try { response = await schoolApi.learningLesson(address, learnerId); }
    catch { response = null; }
    if (certRequestRef.current !== requestToken) return;
    setLoadingLesson(false);
    if (!response?.ok || response.data?.schema !== 'school.learning-lesson/v1') {
      setError({ kind: 'lesson', value });
      return;
    }
    setLesson(response.data);
    setPath([...trail, { kind: 'lesson', value }]);
  }, [learnerId, schoolApi]);

  useEffect(() => {
    if (status !== 'ready') return undefined;
    let alive = true;
    setCatalogs(null);
    setPath([]);
    setLesson(null);
    setLoadingLesson(false);
    setError(null);
    setCertification(null);
    const showFailure = () => {
      if (!alive) return;
      setError({ kind: 'catalog' });
      setCatalogs([]);
    };
    schoolApi.learningCatalogs(learnerId).then(({ ok, data }) => {
      if (!alive) return;
      if (!ok || data?.schema !== 'school.catalog-index/v1' || !Array.isArray(data.catalogs)) {
        showFailure();
        return;
      }
      setCatalogs(data.catalogs);
      const address = resumeRef.current;
      if (address) {
        resumeRef.current = null;
        onResume?.();
        const restored = restoreTrail(data.catalogs, address);
        const last = restored.at(-1);
        if (last?.kind === 'lesson') {
          const parents = restored.slice(0, -1);
          setPath(parents);
          void openLesson(parents, last.value, true);
        } else {
          setPath(restored);
          setError({ kind: 'missing' });
        }
      }
    }, showFailure);
    return () => { alive = false; certRequestRef.current += 1; };
  }, [learnerId, isGuest, status, schoolApi, reload, onResume, openLesson]);

  useEffect(() => { if (error) (retryRef.current ?? missingLessonRef.current)?.focus(); }, [error]);
  useEffect(() => { if (lesson) lessonHeadingRef.current?.focus(); }, [lesson]);
  useEffect(() => {
    if (!browseHeadingRef.current || !pendingBrowseFocus.current || error) return;
    (browseChoiceRef.current ?? browseHeadingRef.current).focus();
    pendingBrowseFocus.current = null;
  }, [path, catalogs, error]);
  useEffect(() => {
    if (!restoringReadinessFocus.current || readiness === 'checking') return;
    restoringReadinessFocus.current = false;
    if (document.activeElement !== document.body) return;
    (readinessRetryRef.current ?? firstAvailableRef.current ?? lessonHeadingRef.current)?.focus();
  }, [readiness]);

  const checkReadiness = useCallback(async () => {
    if (!surfaceId || !lesson) return;
    const { catalog, subject, course, unit } = lesson.context;
    const address = [catalog.catalogId, subject.subjectId, course.courseId, unit.unitId, lesson.lesson.lessonId].join('/');
    const token = ++certRequestRef.current;
    setCertification({ surface: surfaceId, state: 'checking' });
    let response;
    try { response = await schoolApi.certification({ address, surface: surfaceId }); }
    catch { response = null; }
    if (token !== certRequestRef.current) return;
    setCertification(response?.ok && Array.isArray(response.data)
      ? { surface: surfaceId, state: 'checked', rows: response.data }
      : { surface: surfaceId, state: 'failed' });
  }, [lesson, schoolApi, surfaceId]);
  useEffect(() => { void checkReadiness(); }, [checkReadiness]);

  const current = path[path.length - 1] ?? null;
  const choices = useMemo(() => {
    if (!current) return catalogs ?? [];
    if (current.kind === 'catalog') return current.value.subjects ?? [];
    if (current.kind === 'subject') return current.value.courses ?? [];
    if (current.kind === 'course') return current.value.units ?? [];
    if (current.kind === 'unit') return current.value.lessons ?? [];
    return [];
  }, [catalogs, current]);

  const kind = !current ? 'catalog'
    : current.kind === 'catalog' ? 'subject'
      : current.kind === 'subject' ? 'course'
        : current.kind === 'course' ? 'unit'
          : current.kind === 'unit' ? 'lesson' : 'module';

  const open = (value) => {
    setError(null);
    if (kind === 'lesson') void openLesson(path, value);
    else {
      pendingBrowseFocus.current = { id: null };
      setPath(trail => [...trail, { kind, value }]);
    }
  };

  const goTo = (count) => {
    restoringReadinessFocus.current = false;
    const child = path[count];
    pendingBrowseFocus.current = { id: child?.value[`${child.kind}Id`] };
    setPath((trail) => trail.slice(0, count));
    setLoadingLesson(false);
    setLesson(null);
    setError(null);
    setCertification(null);
    certRequestRef.current += 1; // invalidate any certification request still in flight
  };

  const modules = current?.kind === 'lesson' ? (lesson?.lesson?.modules ?? []) : [];
  const availableModules = modules.filter(module => browserModuleAvailable(module, verdictMap));
  const firstAvailable = availableModules[0];
  const trail = path.length > 0 ? (
    <nav className="school-learning-catalog__trail" aria-label="Catalog location" data-lesson={current?.kind === 'lesson' || undefined}>
      <SchoolButton variant="plain" density="compact" onClick={() => goTo(0)}>Catalog</SchoolButton>
      {path.filter(entry => entry.kind !== 'lesson').map((entry, index) => (
        <span key={`${entry.kind}:${entry.value[`${entry.kind}Id`] ?? index}`}>
          <span className="school-learning-catalog__trail-separator" aria-hidden="true">›</span>
          {index === path.length - 1
            ? <span aria-current="page">{entry.value.title}</span>
            : <SchoolButton variant="plain" density="compact" onClick={() => goTo(index + 1)}>{entry.value.title}</SchoolButton>}
        </span>
      ))}
    </nav>
  ) : null;
  return (
    <SchoolActivityFrame className="school-learning-catalog" title="Learning catalog" header={trail}>
      {error && (
        <div className="school-learning-catalog__failure">
          <p className="school-learning-catalog__error" role="alert" ref={missingLessonRef}
            tabIndex={error.kind === 'missing' ? -1 : undefined}>
            {error.kind === 'missing' ? 'That lesson is no longer available in this catalog.'
              : error.kind === 'lesson' ? `Couldn’t open ${error.value.title}.` : 'Couldn’t load the learning catalog.'}
          </p>
          {error.kind !== 'missing' && <SchoolButton ref={retryRef} variant="secondary" density="compact"
            onClick={() => error.kind === 'lesson' ? open(error.value) : setReload(value => value + 1)}>
            {error.kind === 'lesson' ? 'Retry lesson' : 'Try again'}
          </SchoolButton>}
        </div>
      )}
      {catalogs === null && <LoadingState label="Loading the catalog…" />}
      {loadingLesson && <LoadingState label={loadingLesson} />}
      {catalogs !== null && !loadingLesson && current?.kind !== 'lesson' && (
        <>
          <h2 className="school-learning-catalog__browse-heading" ref={browseHeadingRef} tabIndex={-1}>
            {BROWSE_LABELS[kind]}
          </h2>
          <div className="school-learning-catalog__grid">
            {choices.map((choice) => {
              const id = choice[`${kind}Id`];
              return (
                <SchoolButton variant="choice" key={id}
                  ref={id === pendingBrowseFocus.current?.id ? browseChoiceRef : undefined}
                  onClick={() => open(choice)}>
                  <strong>{choice.title}</strong>
                  {choice.description && <span>{choice.description}</span>}
                  {choice.estimatedMinutes && <small>{choice.estimatedMinutes} min</small>}
                </SchoolButton>
              );
            })}
            {choices.length === 0 && !error && (
              <EmptyState
                icon="kind-app"
                title="Nothing here yet."
                hint="Lessons appear as a grown-up publishes catalog courses."
              />
            )}
          </div>
        </>
      )}
      {!loadingLesson && current?.kind === 'lesson' && lesson && (
        <div className="school-learning-catalog__lesson">
          <header>
            <h2 ref={lessonHeadingRef} tabIndex={-1} aria-current="page">
              {lesson.lesson.title}
            </h2>
            {lesson.lesson.objectives?.length > 0 && (
              <ul>{lesson.lesson.objectives.map((objective) => <li key={objective}>{objective}</li>)}</ul>
            )}
            {readiness === 'checking' && !rechecking && (
              <p className="school-learning-catalog__readiness" role="status">Checking which activities can open…</p>
            )}
            {(readiness === 'failed' || rechecking) && <div className="school-learning-catalog__failure school-learning-catalog__failure--readiness">
              {rechecking
                ? <p className="school-learning-catalog__readiness" role="status">Checking what can open…</p>
                : <p className="school-learning-catalog__error" role="alert">Couldn’t check what can open.</p>}
              <SchoolButton ref={readinessRetryRef} variant="secondary" density="compact"
                aria-disabled={rechecking || undefined} onClick={() => {
                  if (rechecking) return;
                  restoringReadinessFocus.current = true;
                  void checkReadiness();
                }}>Check again</SchoolButton>
            </div>}
            {readiness === 'checked' && availableModules.length < modules.length && (
              <p className="school-learning-catalog__readiness" role="status">{availableModules.length
                ? `${availableModules.length} of ${modules.length} activities available here.`
                : 'No activities can open on this screen.'}</p>
            )}
            {readiness === 'unavailable' && <p className="school-learning-catalog__readiness">This screen isn’t set up to open lesson activities.</p>}
          </header>
          <ol className="school-learning-catalog__modules">
            {modules.map((module) => {
              const canOpen = readiness === 'checked' && browserModuleAvailable(module, verdictMap);
              return (
                <li key={module.moduleId}>
                  <SchoolButton ref={module === firstAvailable ? firstAvailableRef : undefined} variant="secondary" density="compact"
                    disabled={!canOpen} onClick={() => canOpen && onLaunch({
                    module,
                    learning: {
                      catalogId: lesson.context.catalog.catalogId,
                      subjectId: lesson.context.subject.subjectId,
                      courseId: lesson.context.course.courseId,
                      unitId: lesson.context.unit.unitId,
                      lessonId: lesson.lesson.lessonId,
                      moduleId: module.moduleId,
                      conceptIds: module.conceptIds ?? [],
                      // Only `type: 'quiz'` modules author this (moduleValidation.mjs);
                      // it's what lets QuizRunner's summary compute a real
                      // passed/failed verdict for a catalog-launched quiz —
                      // without it `learning.unitId` exists but `passed` never
                      // leaves `null` (debt W7b).
                      ...(typeof module.passingPercent === 'number' ? { passingPercent: module.passingPercent } : {}),
                    },
                    certification: verdictMap,
                  })}>
                    <span><strong>{module.title ?? MODULE_LABELS[module.type] ?? 'Activity'}</strong>
                      {MODULE_LABELS[module.type] && <small>{MODULE_LABELS[module.type]}</small>}
                      {!canOpen && readiness === 'checked' && <small>Unavailable on this screen</small>}
                    </span>
                    {canOpen && <span aria-hidden>›</span>}
                  </SchoolButton>
                  {currentUser?.id && module.continuationCode && (
                    <CalculatorContinuationCode learnerId={currentUser.id} moduleCode={module.continuationCode} />
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </SchoolActivityFrame>
  );
}

/** A read-only, offline calculator route. It is intentionally not a login token. */
function CalculatorContinuationCode({ learnerId, moduleCode }) {
  const schoolApi = useSchoolApi();
  const [code, setCode] = useState(null);
  useEffect(() => {
    let alive = true;
    schoolApi.continuationCode({ learnerId, moduleCode }).then(({ ok, data }) => {
      if (alive && ok && data?.schema === 'school.continuation-code/v1') setCode(data.code);
    });
    return () => { alive = false; };
  }, [learnerId, moduleCode, schoolApi]);
  if (!code) return null;
  return <small className="school-learning-catalog__calculator-code">Continue on calculator · Code: {code}</small>;
}
