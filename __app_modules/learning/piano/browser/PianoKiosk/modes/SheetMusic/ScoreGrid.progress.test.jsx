import { render, screen, waitFor } from '@testing-library/react';

vi.mock("../../../../../../../__capabilities/music-notation/browser/renderers/osmdRender.js", () => ({
  prefetchOsmd: () => Promise.resolve(),
}));

const STARTED = 'files:docs/sheet-music/beginner/ode-to-joy.musicxml';
const OPENED = 'files:docs/sheet-music/beginner/hot-cross-buns.musicxml';
const UNTOUCHED = 'files:docs/sheet-music/beginner/jingle-bells.musicxml';
const LIST = [STARTED, OPENED, UNTOUCHED].map((id) => ({ id, type: 'notation', title: id.split('/').pop().replace(/\..*$/, '') }));
vi.mock('../../usePianoList.js', () => ({ default: () => ({ data: LIST, error: null }) }));

const api = vi.fn();
vi.mock('../../../../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: (...args) => api(...args), DaylightAPIText: () => Promise.resolve('') }));

import ScoreGrid from './ScoreGrid.jsx';
import PianoUserContext from '../../PianoUserContext.jsx';

const passage = (id, state, done) => ({ id, start: 0, end: 4, state, steps: { done, total: 4 }, due: false });
const PIECES = [
  { scoreId: STARTED, total: 2, silver: 1, gold: 1, polish: { gem: false, diamond: false },
    passages: [passage('a', 'gold', 4), passage('b', 'learning', 2)] },
  // Opened but nothing earned: no rail.
  { scoreId: OPENED, total: 2, silver: 0, gold: 0, polish: { gem: false, diamond: false },
    passages: [passage('a', 'todo', 0), passage('b', 'todo', 0)] },
];

const renderAs = (currentUser) => render(
  <PianoUserContext.Provider value={{ currentUser, users: [] }}>
    <ScoreGrid groups={[{ label: null, listPath: 'list' }]} onSelect={() => {}} />
  </PianoUserContext.Provider>,
);

beforeEach(() => { api.mockReset(); api.mockResolvedValue({ userId: 'ada', pieces: PIECES }); });

describe('ScoreGrid progress rail', () => {
  it('rails only the posters of pieces the player has started', async () => {
    renderAs('ada');
    await waitFor(() => expect(screen.getAllByTestId('score-progress-rail')).toHaveLength(1));
    expect(api).toHaveBeenCalledWith('api/v1/piano/activity/desk/ada');
    const tile = screen.getByTitle('Ode To Joy');
    const rail = tile.querySelector('[data-testid="score-progress-rail"]');
    expect(rail).not.toBeNull();
    expect([...rail.querySelectorAll('.piano-desk__map i')].map((i) => i.dataset.state)).toEqual(['gold', 'learning']);
    expect(rail.textContent).toContain('1/2');
  });

  it('draws no rail and reads nothing with no player', async () => {
    renderAs(null);
    await Promise.resolve();
    expect(api).not.toHaveBeenCalled();
    expect(screen.queryByTestId('score-progress-rail')).toBeNull();
  });

  it('draws no rail when the read fails', async () => {
    api.mockRejectedValue(new Error('down'));
    renderAs('ada');
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByTestId('score-progress-rail')).toBeNull();
  });
});
