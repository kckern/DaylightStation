import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/** Topic grid for the geography section. Tiles come from GET /geography/decks;
 *  available tiles launch a drill via onLaunch (which enforces identity —
 *  never open a session directly here). Unavailable tiles are greyed. */
import { useSchoolResource } from '../runtime/useSchoolResource.js';
import { useSchoolSurface } from '../portal/SchoolSurface.jsx';

import Icon from "../home/icons/Icon.jsx";

const iconFor = (deckId) => {
  if (deckId.includes('flag')) return 'flags';
  if (deckId.includes('capital')) return 'capitals';
  if (deckId.includes('country')) return 'countries';
  if (deckId.includes('state')) return 'states';
  return 'geography';
};

export default function GeographyGrid({ onLaunch }) {
  const schoolApi = useSchoolApi();
  const { surfaceId, deviceId, resourceStore, provided } = useSchoolSurface();
  const resource = useSchoolResource({
    key: [surfaceId, deviceId, 'geography', 'decks'], store: provided ? resourceStore : undefined,
    load: async () => {
      const result = await schoolApi.geoDecks();
      return result?.ok && !Array.isArray(result.data?.decks)
        ? { ...result, ok: false, error: { kind: 'invalid-data' } } : result;
    },
    isEmpty: data => !data.decks.length,
  });
  const decks = resource.data?.decks ?? [];
  const available = decks.filter(deck => deck.available);
  const upcoming = decks.filter(deck => !deck.available);

  return (
    <SchoolActivityFrame className="school-geo-workspace" title="Geography practice">
      {resource.state === 'loading' && <p role="status" data-testid="geo-grid-loading">Loading geography…</p>}
      {resource.error && (
        <div className="school-browse__inline-status">
          <p role="alert">Couldn’t load geography decks.</p>
          <SchoolButton variant="secondary" density="compact" onClick={resource.retry}>Try again</SchoolButton>
        </div>
      )}
      {resource.state === 'empty' && <p>No geography decks yet.</p>}
      {available.length > 0 && (
        <section className="school-geo-grid" aria-label="Available decks">
          {available.map(deck => (
            <SchoolButton variant="secondary" key={deck.deckId} className="school-geo-tile"
              onClick={() => onLaunch({ id: deck.bankId, title: deck.title, audience: 'generic' }, 'drill')}>
              <Icon name={iconFor(deck.deckId)} className="school-geo-tile__icon" />
              <span>{deck.title}</span>
            </SchoolButton>
          ))}
        </section>
      )}
      {upcoming.length > 0 && (
        <section className="school-geo-upcoming" aria-label="Coming soon">
          <h2>Coming soon</h2>
          <ul>{upcoming.map(deck => <li key={deck.deckId}>{deck.title}</li>)}</ul>
        </section>
      )}
    </SchoolActivityFrame>
  );
}
