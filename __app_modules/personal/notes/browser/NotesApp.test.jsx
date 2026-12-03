import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { DaylightAPI } from '@/lib/api.mjs';
import NotesApp from './NotesApp.jsx';

vi.mock('@/lib/api.mjs', () => ({ DaylightAPI: vi.fn() }));

it('retains a failed Markdown draft and renders the note after retry', async () => {
  let saveAttempts = 0;
  DaylightAPI.mockImplementation(async (path, data, method) => {
    if (path.endsWith('/notebooks')) return { notebooks: [{ id: 'folder', title: 'Home' }] };
    if (method === 'POST') {
      if (++saveAttempts === 1) throw new Error('Joplin is unavailable');
      return { id: 'new', ...data };
    }
    return { notes: [] };
  });
  render(<MemoryRouter><NotesApp /></MemoryRouter>);

  await screen.findByText('No notes found');
  fireEvent.click(screen.getByRole('button', { name: 'New note' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My note' } });
  fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: '**Saved Markdown**' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Joplin is unavailable');
  expect(screen.getByLabelText('Markdown')).toHaveValue('**Saved Markdown**');

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { name: 'My note' })).toBeVisible();
  expect(screen.getByText('Saved Markdown').tagName).toBe('STRONG');
});

function CaptureLocation() {
  return <output aria-label="Current query">{useLocation().search}</output>;
}

it('seeds one Inbox draft from the URL after an authorized retry and saves only on demand', async () => {
  DaylightAPI.mockClear();
  let notebookReads = 0;
  DaylightAPI.mockImplementation(async (path, data, method) => {
    if (path.endsWith('/notebooks')) {
      if (++notebookReads === 1) throw new Error('Offline');
      return { notebooks: [{ id: 'home', title: 'Home' }, { id: 'inbox', title: 'Inbox' }] };
    }
    if (method === 'POST') return { ...data, id: 'saved' };
    return { notes: [] };
  });
  render(<MemoryRouter initialEntries={['/notes?new=%20A%2BB%20%26%20caf%C3%A9%0Ahttps%3A%2F%2Fexample.org%20&view=all']}>
    <NotesApp /><CaptureLocation />
  </MemoryRouter>);

  expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
  expect(screen.getByLabelText('Current query')).toHaveTextContent('new=');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByLabelText('Title')).toHaveValue('A+B & café');
  expect(screen.getByLabelText('Markdown').value).toBe(' A+B & café\nhttps://example.org ');
  expect(screen.getByLabelText('Notebook')).toHaveValue('inbox');
  expect(screen.getByLabelText('Current query')).toHaveTextContent(/^\?view=all$/);
  expect(DaylightAPI.mock.calls.filter(([, , method]) => method === 'POST')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { name: 'A+B & café' })).toBeVisible();
  expect(DaylightAPI.mock.calls.filter(([, , method]) => method === 'POST')).toHaveLength(1);
});

it.each([[[]], [[{ id: 'a', title: 'Inbox' }, { id: 'b', title: 'Inbox' }]]])(
  'requires a notebook choice for a URL capture without a unique Inbox (%j)',
  async notebooks => {
    DaylightAPI.mockClear();
    DaylightAPI.mockImplementation(async path => path.endsWith('/notebooks')
      ? { notebooks } : { notes: [] });
    render(<MemoryRouter initialEntries={['/notes?new=https%3A%2F%2Fexample.org']}>
      <NotesApp />
    </MemoryRouter>);
    expect(await screen.findByLabelText('Markdown')).toHaveValue('https://example.org');
    expect(screen.getByLabelText('Notebook')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(DaylightAPI.mock.calls.every(([path]) => path.startsWith('/api/v1/notes'))).toBe(true);
  },
);

it.each(['/notes', '/notes?new=%20%09'])('leaves the editor closed for %s', async path => {
  DaylightAPI.mockImplementation(async url => url.endsWith('/notebooks')
    ? { notebooks: [{ id: 'inbox', title: 'Inbox' }] } : { notes: [] });
  render(<MemoryRouter initialEntries={[path]}><NotesApp /></MemoryRouter>);
  await screen.findByText('No notes found');
  expect(screen.queryByLabelText('Markdown')).toBeNull();
});

it.each(['https://example.org/article', 'file:///article', undefined])(
  'opens a matching clip from search and shows only web sources (%s)',
  async sourceUrl => {
    const clip = { id: 'clip', title: 'A clipped article', body: 'A **distinctive phrase**.', source_url: sourceUrl };
    DaylightAPI.mockImplementation(async path => {
      if (path.endsWith('/notebooks')) return { notebooks: [] };
      if (path.endsWith('/clip')) return clip;
      return { notes: path.endsWith('?q=distinctive') ? [clip] : [] };
    });
    render(<MemoryRouter><NotesApp /></MemoryRouter>);
    await screen.findByText('No notes found');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'distinctive' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: clip.title }));
    expect(await screen.findByText('distinctive phrase')).toBeVisible();
    if (sourceUrl?.startsWith('https:')) {
      expect(screen.getByRole('link', { name: 'Source' })).toHaveAttribute('href', sourceUrl);
    } else {
      expect(screen.queryByRole('link', { name: 'Source' })).toBeNull();
    }
  },
);
