import { Router } from 'express';

export function createNotesRouter({ adapter, owner, missing = [] }) {
  const router = Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user?.sub) return res.status(401).json({ error: 'Sign in to open Notes' });
    if (!adapter || !owner) {
      const names = missing.length ? missing : ['data_api_url', 'data_api_token', 'owner'];
      return res.status(503).json({ error: `Notes is not configured: missing ${names.join(', ')} (household auth joplin.yml)`, missing: names });
    }
    if (req.user.sub !== owner) return res.status(403).json({ error: 'This Joplin account belongs to another user' });
    next();
  });

  router.param('id', (req, res, next, id) => {
    if (!/^[a-f\d]{32}$/i.test(id)) return res.status(400).json({ error: 'Invalid note ID' });
    next();
  });

  const handle = operation => async (req, res) => {
    try {
      await operation(req, res);
    } catch (error) {
      const status = error.status === 404 ? 404 : 502;
      res.status(status).json({ error: status === 404 ? 'Note not found' : 'Joplin could not complete the request' });
    }
  };

  router.get('/', handle(async (req, res) => {
    const { q } = req.query;
    if (q !== undefined && typeof q !== 'string') return res.status(400).json({ error: 'Invalid search query' });
    const notes = q?.trim() ? await adapter.searchNotes(q.trim(), { summary: true }) : await adapter.listNotes({ summary: true });
    res.json({ notes });
  }));
  router.get('/notebooks', handle(async (_req, res) => res.json({ notebooks: await adapter.listNotebooks() })));
  router.get('/:id', handle(async (req, res) => res.json(await adapter.getNote(req.params.id))));

  const write = handle(async (req, res) => {
    const { title, body, parent_id } = req.body ?? {};
    if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' ||
        typeof parent_id !== 'string' || !/^[a-f\d]{32}$/i.test(parent_id)) {
      return res.status(400).json({ error: 'A title, Markdown body, and notebook are required' });
    }
    const note = { title: title.trim(), body, parent_id };
    if (req.params.id) return res.json(await adapter.updateNote(req.params.id, note));
    return res.status(201).json(await adapter.createNote(note));
  });
  router.post('/', write);
  router.put('/:id', write);
  router.delete('/:id', handle(async (req, res) => {
    await adapter.trashNote(req.params.id);
    res.json({ trashed: true });
  }));

  return router;
}
