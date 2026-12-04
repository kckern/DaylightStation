import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SUBJECTS, subjectHasContent } from "./subjects.js";
import StudentPanel from "./StudentPanel.jsx";
import Icon from "./icons/Icon.jsx";

/** School's subject shelves, learner panel and resources on a single workspace. */
export default function SchoolHome({ grouped, onOpen, bankTitles }) {
  const libraryCount = grouped.library.materials.length + grouped.library.banks.length;
  return (
    <SchoolActivityFrame className="school-home-workspace">
      <div className="school-home2">
        <div className="school-home2__learner">
          <StudentPanel onOpen={onOpen} bankTitles={bankTitles} />
        </div>
        <nav className="school-home2__rail" aria-label="School resources">
          <SchoolButton variant="plain" type="button" className="school-home2__library" onClick={() => onOpen('catalog')}>
            <span className="school-home2__subject-label">Catalog</span>
            <span className="school-home2__subject-hint">Courses, units, and lessons</span>
          </SchoolButton>
          <SchoolButton variant="plain" type="button" className="school-home2__library" onClick={() => onOpen('library')}>
            <span className="school-home2__subject-label">Library</span>
            <span className="school-home2__subject-hint">
              {libraryCount ? `${libraryCount} ${libraryCount === 1 ? 'item' : 'items'} to browse` : 'Reference and browsing'}
            </span>
          </SchoolButton>
          <SchoolButton variant="plain" type="button" className="school-home2__library" onClick={() => onOpen('banks')}>
            <span className="school-home2__subject-label"><Icon name="kind-deck" className="school-home2__library-icon" /> Practice</span>
            <span className="school-home2__subject-hint">Quizzes and flashcards</span>
          </SchoolButton>
          <SchoolButton variant="plain" type="button" className="school-home2__library" onClick={() => onOpen('print')}>
            {/* Inline SVG, never emoji (kiosk icon rule — WebView tofu). */}
            <span className="school-home2__subject-label"><Icon name="print" className="school-home2__library-icon" /> Print</span>
            <span className="school-home2__subject-hint">Worksheets you can print</span>
          </SchoolButton>
        </nav>
        <section className="school-home2__subjects" aria-label="Subjects">
          {SUBJECTS.map((s) => {
            const shelf = grouped.bySubject[s.id];
            const has = subjectHasContent(shelf);
            return (
              <SchoolButton variant="plain"
                key={s.id}
                type="button"
                className={`school-home2__subject${has ? '' : ' is-empty'}`}
                onClick={has ? () => onOpen(`subject:${s.id}`) : undefined}
                disabled={!has}
              >
                <Icon name={s.id} className="school-home2__subject-icon" />
                <span className="school-home2__subject-label">{s.label}</span>
                <span className="school-home2__subject-hint">{has ? s.hint : 'No activities yet'}</span>
              </SchoolButton>
            );
          })}
        </section>
      </div>
    </SchoolActivityFrame>
  );
}
