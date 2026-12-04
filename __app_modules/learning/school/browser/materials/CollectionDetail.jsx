import { useSchoolApi } from '../runtime/useSchoolApi.js';
import MaterialLoadRecovery from './MaterialLoadRecovery.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * CollectionDetail — an audio anthology (Shakespeare Tales, I Survived) opened
 * from the shelf. The anthology is ONE tile; here it fans out into its works
 * (plays / books), laid out like the video course browser: the collection
 * poster + context on the left, a grid of square work tiles on the right.
 * Selecting a work opens that work's chapter list (`onOpenWork`).
 *
 * Purely presentational — MaterialsSection owns the selection and the
 * breadcrumb; this component only fetches and renders the works.
 */
import { useEffect, useRef, useState } from 'react';

import { sizedPlexImage, ART_BOX } from "../plexImage.js";

export default function CollectionDetail({ collection, onOpenWork, initialWorkId = null }) {
  const schoolApi = useSchoolApi();
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const retryFocus = useRef(null);
  const resultFocusRef = useRef(null);
  const current = result?.collectionId === collection.id ? result : null;
  const works = current?.works ?? null;
  const failed = current !== null && works === null;
  const retrying = failed && current.attempt !== attempt;

  useEffect(() => {
    let active = true;
    const finish = (nextWorks) => {
      if (!active) return;
      active = false;
      clearTimeout(deadline);
      setResult({ collectionId: collection.id, attempt, works: nextWorks });
    };
    const deadline = setTimeout(() => finish(null), 15000);
    schoolApi.materialWorks(collection.id).then(
      ({ ok, data }) => finish(ok && Array.isArray(data) ? data : null),
      () => finish(null),
    );
    return () => { active = false; clearTimeout(deadline); };
  }, [collection.id, attempt, schoolApi]);

  useEffect(() => {
    if (!works || retryFocus.current !== collection.id) return;
    retryFocus.current = null;
    const target = resultFocusRef.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) {
      target.focus();
    }
  }, [collection.id, works]);

  // Deep-link restore: once the works resolve, auto-open the one the URL named
  // (one-shot per requested id) so a leaf URL descends past the works browser.
  const consumedRef = useRef(null);
  useEffect(() => {
    if (!initialWorkId || !works || consumedRef.current === initialWorkId) return;
    const w = works.find((x) => x.id === initialWorkId);
    if (w) { consumedRef.current = initialWorkId; onOpenWork(w); }
  }, [initialWorkId, works, onOpenWork]);

  if (failed) {
    return (
      <div className="school-material-detail">
        <MaterialLoadRecovery target="this collection" retrying={retrying} onRetry={() => {
          retryFocus.current = collection.id;
          setAttempt((value) => value + 1);
        }} />
      </div>
    );
  }

  if (works === null) {
    return (
      <div className="school-material-detail">
        <p className="school-loading-status" role="status">Loading {collection.title}…</p>
        <div className="school-material-detail__layout school-skel" aria-hidden="true">
          <aside className="school-material-detail__info">
            <div className="school-skel__poster" />
            <div className="school-skel__line school-skel__line--sm" />
          </aside>
          <ul className="school-material-detail__works">
            {Array.from({ length: 8 }).map((_, i) => <li key={i}><span className="school-skel__tile" /></li>)}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="school-material-detail">
      <div className={`school-material-detail__layout${collection.poster ? '' : ' school-material-detail__layout--no-poster'}`}>
        {collection.poster && (
          <aside className="school-material-detail__info">
            <img className="school-material-detail__poster" src={sizedPlexImage(collection.poster, ...ART_BOX.detailPoster)} alt="" />
          </aside>
        )}
        <div className="school-material-detail__units-panel">
          {works.length > 0 && (
            <p className="school-material-detail__work-count">{works.length} {works.length === 1 ? 'work' : 'works'}</p>
          )}
          {works.length === 0 && (
            <div ref={resultFocusRef} tabIndex={-1} className="school-material-detail__empty">Nothing here yet.</div>
          )}
          {works.length > 0 && (
            <ul className="school-material-detail__works">
              {works.map((w, index) => (
                <li key={w.id}>
                  <SchoolButton ref={index === 0 ? resultFocusRef : undefined} variant="plain" type="button" className="school-materials__tile school-materials__tile--square" onClick={() => onOpenWork(w)}>
                    {w.poster ? (
                      <img className="school-materials__poster" src={sizedPlexImage(w.poster, ...ART_BOX.gridSquare)} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <div className="school-materials__poster school-materials__poster--placeholder"><span>{w.title}</span></div>
                    )}
                    <h3 className="school-materials__title">{w.title}</h3>
                    {w.unitCount != null && <p className="school-materials__meta">{w.unitCount} chapters</p>}
                  </SchoolButton>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
