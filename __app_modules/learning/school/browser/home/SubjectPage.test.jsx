import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import LibraryPage from './LibraryPage.jsx';
import SubjectPage from "./SubjectPage.jsx";
import { schoolApi } from "../schoolApi.js";

// Same mock shapes as MaterialsSection.renderprop.test.jsx (materials/) — this
// test renders the REAL MaterialsSection (via the real SubjectPage) so opening
// a detail genuinely replaces the catalog; only the network-backed leaves are
// stubbed.
vi.mock("../schoolApi.js", () => ({
  schoolApi: {
    banks: vi.fn(async () => ({ ok: true, data: [] })),
    materialUnits: vi.fn(async () => ({ ok: true, status: 200, data: { units: [] } })),
    quizRequests: vi.fn(async () => ({ ok: true, status: 200, data: [] })),
    materialProgress: vi.fn(async () => ({ ok: true, status: 200, data: [] })),
  },
}));

vi.mock("../materials/SchoolMaterialPlayer.jsx", () => ({
  default: () => <div data-testid="player-stub" />,
}));

let profile;
vi.mock("../identity/SchoolProfileContext.jsx", () => ({
  useSchoolProfile: () => profile,
}));

vi.mock("../useSchoolBreadcrumb.js", () => ({
  useSchoolBreadcrumb: () => {},
}));

const shelf = {
  materials: [
    { id: 'plex:v1', title: 'Big History', medium: 'video', category: 'course' },
    { id: 'plex:a1', title: 'I Survived', medium: 'audio', category: 'listening' },
  ],
  banks: [{ id: 'b1', title: 'US States', itemCount: 10, audience: 'generic' }],
  courses: [{ id: 'glossika-korean', label: 'Glossika Korean' }],
};

beforeEach(() => {
  profile = { currentUser: { id: 'learner2', name: 'learner2' }, isGuest: false, openPicker: vi.fn() };
});

describe('SubjectPage', () => {
  it('renders ALL four shelves — Practice included (design audit #1: the quiz corpus must be reachable by walking)', async () => {
    render(
      <SubjectPage
        subjectId="writing"
        shelf={shelf}
        onLaunch={vi.fn()}
        onOpen={vi.fn()}
        onMaterialNav={vi.fn()}
      />
    );
    // Let the (empty) progress fetch resolve so the ranking re-render settles
    // before asserting, since SubjectPage now owns that fetch.
    await screen.findByText('Watch');
    expect(screen.getByText('Watch')).toBeInTheDocument();
    expect(screen.getByText('Listen')).toBeInTheDocument();
    expect(screen.getByText('Apps')).toBeInTheDocument();
    // Wave 9: the Practice shelf renders its banks like any other kind.
    expect(screen.getByText('Practice')).toBeInTheDocument();
    expect(screen.getByText('US States')).toBeInTheDocument();

    // Video/audio tiles without a poster render a text placeholder AND the
    // clamped title, so the title text appears twice — assert presence, not
    // uniqueness.
    expect(screen.getAllByText('Big History').length).toBeGreaterThan(0);
    expect(screen.getAllByText('I Survived').length).toBeGreaterThan(0);
    // writing's built-in program (typing) plus the language course, both Apps.
    expect(screen.getByText('Typing')).toBeInTheDocument();
    expect(screen.getByText('Glossika Korean')).toBeInTheDocument();
  });

  it('hides the subject-level Apps/Practice sections once a material detail is open (the hierarchy fix)', async () => {
    render(
      <SubjectPage
        subjectId="writing"
        shelf={shelf}
        onLaunch={vi.fn()}
        onOpen={vi.fn()}
        onMaterialNav={vi.fn()}
        initialMaterialPath={['plex:v1']}
      />
    );
    // The detail replaced the catalog — wait for MaterialDetail's async fetch.
    await screen.findByText('No episodes yet.');
    expect(screen.queryByText('Apps')).not.toBeInTheDocument();
    expect(screen.queryByText('Practice')).not.toBeInTheDocument();
    expect(screen.queryByText('Watch')).not.toBeInTheDocument();
    expect(screen.queryByText('Listen')).not.toBeInTheDocument();
  });

  it('floats a started video above a fresh one within the Watch section (rankWithin applied)', async () => {
    const rankingShelf = {
      ...shelf,
      materials: [
        ...shelf.materials,
        { id: 'plex:v2', title: 'Second Video', medium: 'video', category: 'course' },
      ],
    };
    // Clear call history from earlier tests in this file (no per-test mock
    // reset here) so the call-count assertion below reflects only this render.
    schoolApi.materialProgress.mockClear();
    schoolApi.materialProgress.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: [
        {
          materialId: 'plex:v2',
          unitsDone: 1,
          unitTotal: 3,
          lastActivity: '2026-07-20T10:00:00Z',
          percent: 33,
        },
      ],
    });

    render(
      <SubjectPage
        subjectId="writing"
        shelf={rankingShelf}
        onLaunch={vi.fn()}
        onOpen={vi.fn()}
        onMaterialNav={vi.fn()}
      />
    );

    const watchHeading = await screen.findByText('Watch');
    const watchSection = watchHeading.closest('section');
    await waitFor(() => {
      expect(within(watchSection).getAllByRole('heading', { level: 3 })).toHaveLength(2);
    });
    const titles = within(watchSection)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(titles.indexOf('Second Video')).toBeLessThan(titles.indexOf('Big History'));

    // The started video carries its per-user percent (joined onto the item
    // before ranking), so its tile renders the progress underline. (The title
    // renders in both the poster placeholder and the <h3>, so locate the tile
    // via its heading to stay unambiguous.)
    const startedHeading = within(watchSection)
      .getAllByRole('heading', { level: 3 })
      .find((h) => h.textContent === 'Second Video');
    const startedTile = startedHeading.closest('.school-tile');
    expect(startedTile.querySelector('.school-tile__progress')).not.toBeNull();

    // One fetch per subject open: SubjectPage owns the progress fetch (used for
    // ranking + the tiles' progress underline), so nothing refetches on top.
    expect(schoolApi.materialProgress).toHaveBeenCalledTimes(1);
  });

  it('renders "Nothing on this shelf yet." for a wholly empty shelf with no program', () => {
    render(
      <SubjectPage
        subjectId="math"
        shelf={{ materials: [], banks: [], courses: [] }}
        onLaunch={vi.fn()}
        onOpen={vi.fn()}
        onMaterialNav={vi.fn()}
      />
    );
    expect(screen.getByText('Nothing on this shelf yet.')).toBeInTheDocument();
  });

  it('shows a loading skeleton (not the empty state) while the catalog is still fetching', () => {
    const { container } = render(
      <SubjectPage
        subjectId="math"
        shelf={{ materials: [], banks: [], courses: [] }}
        onLaunch={vi.fn()}
        onOpen={vi.fn()}
        onMaterialNav={vi.fn()}
        catalogLoading
      />
    );
    expect(container.querySelector('.school-skel__poster')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Loading Math & Money…');
    expect(screen.queryByText('Nothing on this shelf yet.')).toBeNull();
  });
});


it('keeps Library practice on the shelf while a material detail uses the shared workspace', async () => {
  render(<LibraryPage library={{ materials: shelf.materials }} onLaunch={vi.fn()} />);
  const practice = await screen.findByRole('heading', { name: 'Practice' });
  expect(practice.closest('.school-activity')).toHaveAttribute('data-layout', 'workspace');
  fireEvent.click(screen.getByRole('button', { name: /Big History/ }));
  expect(await screen.findByText('No episodes yet.')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Practice' })).toBeNull();
});

it('lets a learner retry the Library practice collection after a failed read', async () => {
  schoolApi.banks.mockResolvedValueOnce({ ok: false, status: 503, data: null });
  render(<LibraryPage library={{ materials: [] }} onLaunch={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No quizzes here yet.')).toBeInTheDocument();
});
