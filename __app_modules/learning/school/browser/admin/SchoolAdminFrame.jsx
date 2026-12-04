import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolSurfaceProvider } from '../portal/SchoolSurface.jsx';
import './SchoolAdmin.scss';

const sections = [
  ['review', 'Review queue'],
  ['sessions', 'Work sessions'],
  ['planning', 'Planning'],
  ['virtual-console', 'Virtual console'],
];

export default function SchoolAdminFrame({ section, title, description, onRefresh, refreshing, actions, sectionPicker, children }) {
  return (
    <SchoolSurfaceProvider surfaceId={`admin-${section}`} density="compact">
      <SchoolActivityFrame className="school-admin" actions={actions} header={
        <header className="school-admin__header">
          <nav className="school-admin__nav" aria-label="School administration">
            {sections.map(([id, label]) => (
              <a key={id} href={`/admin/school/${id}`} aria-current={section === id ? 'page' : undefined}>{label}</a>
            ))}
          </nav>
          {sectionPicker}
        </header>
      }>
        <div className="school-admin__body">
          <div className="school-admin__heading">
            <div>
              <h1 className="school-activity__title">{title}</h1>
              {description && <p>{description}</p>}
            </div>
            {onRefresh && <SchoolButton variant="secondary" type="button" onClick={onRefresh} busy={refreshing}>Refresh</SchoolButton>}
          </div>
          {children}
        </div>
      </SchoolActivityFrame>
    </SchoolSurfaceProvider>
  );
}
