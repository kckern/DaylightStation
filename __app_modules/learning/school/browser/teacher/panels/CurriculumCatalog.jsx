import { useState } from 'react';
import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { useLanguageApi } from '../../runtime/useSchoolFeatureApi.js';
/**
 * CurriculumCatalog — the curriculum page's landing state: one card per
 * course, not one row per lesson. Lessons (and per-lesson pass overrides)
 * live on the course drill-in page (`<base>/curriculum/<courseId>`), which
 * kills the tens-of-thousands-of-pixels flat render and its army of
 * identical Set forms (UX audit C10).
 */


import { usePanelFetch } from "../usePanelFetch.js";
import PanelFrame from "./PanelFrame.jsx";
import SafeImg from "./SafeImg.jsx";
import { teacherBaseFor } from "../teacherUrl.js";
import { passSummary } from "./curriculumPassSummary.js";

export default function CurriculumCatalog() {
  const schoolApi = useSchoolApi();
  const languageApi = useLanguageApi();
  const base = teacherBaseFor(globalThis.location?.pathname ?? '');
  const catalog = usePanelFetch(() => schoolApi.curriculumUnits(), {
    panel: 'curriculum-catalog',
    notFoundAs: 'unavailable',
    isEmpty: (d) => !(d?.units ?? []).length,
  });
  const overrides = usePanelFetch(() => schoolApi.passOverrides(), { panel: 'pass-overrides', nullAs: 'empty' });
  const languageCourses = usePanelFetch(() => languageApi.courses(), { panel: 'sentence-ladder-preview', nullAs: 'empty' });
  const overrideMap = overrides.data?.overrides ?? {};

  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  const units = catalog.data?.units ?? [];
  const byCourse = new Map();
  const standalone = [];
  for (const unit of units) {
    if (unit.courseId) {
      if (!byCourse.has(unit.courseId)) byCourse.set(unit.courseId, []);
      byCourse.get(unit.courseId).push(unit);
    } else standalone.push(unit);
  }

  const courses = [...byCourse.entries()].map(([id, list]) => ({
    id, list, title: list.find((unit) => unit.courseTitle)?.courseTitle ?? id,
  })).filter(({ title }) => title.toLocaleLowerCase().includes(query));
  const showStandalone = standalone.length > 0 && 'standalone lessons'.includes(query);

  return (
    <PanelFrame
      title="Courses"
      state={catalog.state}
      retry={catalog.retry}
      emptyCopy="No courses have been published yet."
      unavailableCopy="The curriculum catalog isn't available on this install."
    >
      <label className="teacher-manage__search">
        Find a course
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      {courses.length === 0 && !showStandalone && <p className="teacher-panel__empty" role="status">No courses match “{search.trim()}”.</p>}
      <div className="teacher-course-catalog" data-testid="curriculum-catalog">
        {courses.map(({ id: courseId, list, title }) => (
          <div key={courseId} className="teacher-course-catalog__card">
            <a className="teacher-course-catalog__open" href={`${base}/curriculum/${encodeURIComponent(courseId)}`}>
              <SafeImg src={`/api/v1/school/teacher/curriculum/${encodeURIComponent(courseId)}/poster.jpg`} alt="" fallback="" />
              <strong>{title}</strong>
              <span>{list.length} lesson{list.length === 1 ? '' : 's'} · {passSummary(list, overrideMap)}</span>
            </a>
            <a
              className="teacher-reportcard__pdf"
              href={`/api/v1/school/syllabus?courseId=${encodeURIComponent(courseId)}&format=pdf`}
              target="_blank"
              rel="noreferrer"
              aria-label={`Syllabus PDF for ${title}`}
            >
              Syllabus PDF
            </a>
          </div>
        ))}
        {showStandalone && (
          <div className="teacher-course-catalog__card teacher-course-catalog__card--standalone">
            <strong>Standalone lessons</strong>
            <span>{standalone.length} lesson{standalone.length === 1 ? '' : 's'} · {passSummary(standalone, overrideMap)}</span>
          </div>
        )}
      </div>
      {languageCourses.state === 'ok' && (languageCourses.data ?? []).length > 0 && (
        <section className="teacher-curriculum__sandbox" aria-label="Guest previews">
          <h3>Try as guest</h3>
          <p>Open a Sentence Ladder lesson without a learner, history, or saved work.</p>
          <ul>
            {languageCourses.data.map((course) => (
              <li key={course.id}>
                <a className="teacher-curriculum__preview" href={`/school/sentence-ladder-preview/${encodeURIComponent(course.id)}`} target="_blank" rel="noreferrer">
                  Try {course.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </PanelFrame>
  );
}
