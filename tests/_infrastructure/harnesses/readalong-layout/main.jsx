// Readalong layout harness: mounts the REAL shell inside a replica of the
// Portal's screen-framework ancestry (screen-root 1280x800 → screen-panel →
// screen-widget--full → school-app--locked → school-app__body), exactly as
// captured from the live tablet DOM.
import { createRoot } from 'react-dom/client';
import SchoolReadalong from '../../../../__app_modules/learning/school/browser/lesson/SchoolReadalong.jsx';
import { SchoolSurfaceProvider } from '../../../../__app_modules/learning/school/browser/portal/SchoolSurface.jsx';
import '@mantine/core/styles.css';
import '../../../../__capabilities/screen-host/browser/panels/PanelRenderer.css';
import "../../../../__app_modules/learning/school/browser/School.scss";

const parts = [
  { id: 'p1', title: 'Psalms 49', contentId: 'readalong:scripture/fixture-ps-49' },
  { id: 'p2', title: 'Psalms 50', contentId: 'readalong:scripture/fixture-ps-50' },
  { id: 'p3', title: 'Psalms 51', contentId: 'readalong:scripture/fixture-ps-51' },
  { id: 'p4', title: 'Psalms 61', contentId: 'readalong:scripture/fixture-ps-61' },
];

const scenario = new URLSearchParams(location.search).get('state');
const report = () => {
  if (scenario === 'code') return Promise.resolve({ gate: 'open', code: ['B', 'D', 'A', 'C', 'E'] });
  if (scenario === 'more' || scenario === 'unavailable') {
    return Promise.resolve({ gate: scenario === 'more' ? 'closed' : 'unavailable', remainingParts: scenario === 'more' ? 1 : null });
  }
  return Promise.resolve(null);
};

createRoot(document.getElementById('root')).render(
  <div className="screen-root" style={{ width: '100vw', height: '100dvh', display: 'flex', position: 'relative', overflow: 'hidden' }}>
    <div className="screen-panel" style={{ flex: '1 1 auto', height: '100%', boxSizing: 'border-box' }}>
      <div className="screen-widget screen-widget--full" style={{ flex: '1 1 auto' }}>
        <SchoolSurfaceProvider>
          <div className="school-app school-app--locked">
            <main className="school-app__body">
              <SchoolReadalong
                title="Psalms 49, 50, 51 and 61"
                parts={scenario === 'empty' ? [] : scenario === 'more' || scenario === 'unavailable' ? parts.slice(0, 1) : parts}
                progress={{}}
                participation={scenario ? 'required' : 'optional'}
                onProgress={report}
                onExit={() => { document.body.dataset.exited = 'true'; }}
              />
            </main>
          </div>
        </SchoolSurfaceProvider>
      </div>
    </div>
  </div>
);
