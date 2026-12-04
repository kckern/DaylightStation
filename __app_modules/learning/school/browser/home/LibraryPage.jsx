import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import MaterialGrid from '../materials/MaterialGrid.jsx';
import MaterialsSection from "../materials/MaterialsSection.jsx";
import BankBrowser from "../browse/BankBrowser.jsx";

/**
 * The Library — reference material plus everything unshelved: content for
 * looking things up or free browsing, never part of a curriculum. The
 * Practice group shows EVERY bank, grouped by subject (design audit #2):
 * the old untagged-only filter told children a full room was empty.
 */
export default function LibraryPage({ library, guestOnly, onLaunch, notice, initialMaterialPath = [], onMaterialNav }) {
  return (
    <SchoolActivityFrame className="school-shelf-workspace">
      <MaterialsSection
        materials={library.materials}
        initialMaterialPath={initialMaterialPath}
        onMaterialNav={onMaterialNav}
        sectionLabel="Library"
        renderCatalog={({ onSelect }) => (
          <div className="school-subject">
            {library.materials.length > 0 && (
              <section className="school-subject__group" aria-label="Materials">
                <h2 className="school-subject__heading">Materials</h2>
                <MaterialGrid materials={library.materials} onSelect={onSelect} />
              </section>
            )}
            <section className="school-subject__group" aria-label="Practice">
              <h2 className="school-subject__heading">Practice</h2>
              <BankBrowser guestOnly={guestOnly} onLaunch={onLaunch} notice={notice} grouped />
            </section>
          </div>
        )}
      />
    </SchoolActivityFrame>
  );
}
