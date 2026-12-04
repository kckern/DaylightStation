import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { useSchoolResource } from '../../runtime/useSchoolResource.js';
import { useSchoolSurface } from '../../portal/SchoolSurface.jsx';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useRef, useState } from 'react';
import EmptyState, { LoadingState } from '../../home/EmptyState.jsx';

/** Standalone rich-deck shelf; course launch remains the preferred contextual path. */
export default function FlashcardDeckBrowser({ onLaunch }) {
  const schoolApi = useSchoolApi();
  const { surfaceId, resourceStore, provided } = useSchoolSurface();
  const catalogue = useSchoolResource({
    key: [surfaceId, 'flashcard-decks'],
    store: provided ? resourceStore : undefined,
    load: async () => {
      const result = await schoolApi.flashcardDecks();
      return { ...result, data: Array.isArray(result.data?.decks) ? result.data.decks : [] };
    },
    isEmpty: decks => !decks.length,
  });
  const launching = useRef(false);
  const [openingDeck, setOpeningDeck] = useState(null);
  const [failedDeck, setFailedDeck] = useState(null);

  const launch = async deck => {
    if (launching.current) return;
    launching.current = true;
    setOpeningDeck(deck.id);
    setFailedDeck(null);
    try {
      await onLaunch(deck);
    } catch {
      setFailedDeck(deck.id);
    } finally {
      launching.current = false;
      setOpeningDeck(null);
    }
  };

  return (
    <section className="school-browse" aria-label="Flashcard decks">
      <h2 className="school-browse__heading">Flashcard decks</h2>
      {catalogue.state === 'loading' && <LoadingState label="Loading flashcards…" />}
      {catalogue.error && (
        <div className="school-browse__inline-status">
          <p role="alert">The flashcard shelf wouldn’t load.</p>
          <SchoolButton variant="secondary" density="compact" onClick={catalogue.retry}>Try again</SchoolButton>
        </div>
      )}
      {catalogue.state === 'empty' && (
        <EmptyState icon="kind-deck" title="No flashcard decks yet." hint="Course decks appear here after they’re published." />
      )}
      {catalogue.state === 'ready' && (
        <div className="school-browse__grid">
          {catalogue.data.map(deck => (
            <article className="school-browse__card" key={deck.id} data-opening={openingDeck === deck.id || undefined}>
              <h3 className="school-browse__title">{deck.title}</h3>
              <p className="school-browse__meta">{deck.cardCount} {deck.cardCount === 1 ? 'card' : 'cards'}</p>
              {deck.description && <p className="school-browse__description">{deck.description}</p>}
              {failedDeck === deck.id && <p role="alert">Couldn’t open this deck. Try again.</p>}
              <div className="school-browse__actions">
                {openingDeck === deck.id
                  ? <p className="school-browse__opening" role="status">Opening deck…</p>
                  : (
                    <SchoolButton variant="secondary" density="compact" type="button"
                      aria-label={`Study ${deck.title}`} disabled={openingDeck !== null} onClick={() => launch(deck)}>
                      Study
                    </SchoolButton>
                  )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
