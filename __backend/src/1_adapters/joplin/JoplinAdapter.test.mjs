import { describe, expect, it, vi } from 'vitest'
import { JoplinAdapter } from './JoplinAdapter.mjs'

const options = { baseUrl: 'http://joplin-client:41184/', token: 'test-token' }

describe('JoplinAdapter', () => {
  it('reads all search pages and preserves Markdown bodies', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'a', body: '# A' }], has_more: true }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'b', body: '# B' }], has_more: false }))
    const adapter = new JoplinAdapter({ ...options, fetch })
    expect(await adapter.searchNotes('tag:school & work')).toEqual([
      { id: 'a', body: '# A' }, { id: 'b', body: '# B' },
    ])
    const [first, second] = fetch.mock.calls.map(([url]) => url)
    expect(first.pathname).toBe('/search')
    expect(first.searchParams.get('query')).toBe('tag:school & work')
    expect(first.searchParams.get('token')).toBe(options.token)
    expect(second.searchParams.get('page')).toBe('2')
  })

  it('creates a Markdown note in the requested notebook', async () => {
    const note = { title: 'Test', body: '# Markdown', parent_id: 'folder' }
    const fetch = vi.fn(async () => Response.json({ id: 'note', ...note }))
    const adapter = new JoplinAdapter({ ...options, fetch })
    expect(await adapter.createNote(note)).toEqual({ id: 'note', ...note })
    const [[url, request]] = fetch.mock.calls
    expect(url.pathname).toBe('/notes')
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body)).toEqual(note)
  })

  it('does not include the token or response body in errors', async () => {
    const fetch = vi.fn(async () => new Response('test-token', { status: 403 }))
    const adapter = new JoplinAdapter({ ...options, fetch })
    await expect(adapter.getNote('id')).rejects.toThrow(/^Joplin Data API returned HTTP 403$/)
  })
})

it('updates the notebook and moves the note to trash without permanent deletion', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'id', parent_id: 'new-folder' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  const adapter = new JoplinAdapter({ ...options, fetch });

  expect(await adapter.updateNote('id', { parent_id: 'new-folder' })).toEqual({ id: 'id', parent_id: 'new-folder' });
  await adapter.trashNote('id');

  const [[updateUrl, update], [deleteUrl, deletion]] = fetch.mock.calls;
  expect(updateUrl.pathname).toBe('/notes/id');
  expect(update.method).toBe('PUT');
  expect(JSON.parse(update.body)).toEqual({ parent_id: 'new-folder' });
  expect(deleteUrl.pathname).toBe('/notes/id');
  expect(deleteUrl.searchParams.has('permanent')).toBe(false);
  expect(deletion.method).toBe('DELETE');
});

it('requests the Markdown body and source URL when opening an article clip', async () => {
  const clip = { id: 'clip', body: '# Article', source_url: 'https://example.org/article' }
  const fetch = vi.fn(async () => Response.json(clip))
  const adapter = new JoplinAdapter({ ...options, fetch });
  expect(await adapter.getNote('clip')).toEqual(clip);
  const fields = fetch.mock.calls[0][0].searchParams.get('fields').split(',');
  expect(fields).toEqual(expect.arrayContaining(['body', 'source_url']));
});
