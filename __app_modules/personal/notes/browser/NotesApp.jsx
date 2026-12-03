import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AppChrome, Button, EmptyState, ErrorState, LoadingState, Select } from '@/lib/ui';
import LoginScreen from '@/modules/Auth/LoginScreen.jsx';
import getLogger from '@/lib/logging/Logger.js';
import useDocumentTitle from '@/hooks/useDocumentTitle.js';
import { DaylightAPI } from '@/lib/api.mjs';
import './NotesApp.scss';

const base = '/api/v1/notes';
const notePath = id => `${base}/${encodeURIComponent(id)}`;

let _logger;
const logger = () => (_logger ??= getLogger().child({ component: 'notes' }));

const RETRY_SECONDS = [2, 4, 8, 30];
const MISSING_WORDS = {
  data_api_url: 'the Joplin address',
  data_api_token: 'the Joplin access token',
  owner: 'which user owns the notes',
};
const missingWords = names => {
  const words = names.map(name => MISSING_WORDS[name] ?? name.replaceAll('_', ' '));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0];
};

function captureDraft(searchParams, notebooks) {
  const body = searchParams.get('new');
  if (!body?.trim()) return null;
  const firstLine = body.split(/\r\n|[\r\n]/).map(line => line.trim()).find(Boolean);
  const inboxes = notebooks.filter(item => !item.parent_id && item.title === 'Inbox');
  return {
    title: Array.from(firstLine).slice(0, 120).join(''),
    body,
    parent_id: inboxes.length === 1 ? inboxes[0].id : '',
  };
}

export default function NotesApp() {
  useDocumentTitle('Notes');
  const [notebooks, setNotebooks] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const { key: locationKey } = useLocation();
  const handledCapture = useRef(null);
  const [notes, setNotes] = useState(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState('');
  const [note, setNote] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadIssue, setLoadIssue] = useState(null);
  const [detailError, setDetailError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [opening, setOpening] = useState(null);
  const readRequest = useRef(null);
  const originalDraft = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const path = query ? `${base}?q=${encodeURIComponent(query)}` : base;
    let timer = null;
    let attempt = 0;
    setLoadIssue(null);
    const load = () => {
      Promise.all([
        DaylightAPI(path, {}, 'GET', { signal: controller.signal }),
        DaylightAPI(`${base}/notebooks`, {}, 'GET', { signal: controller.signal }),
      ]).then(([list, folders]) => {
        if (controller.signal.aborted) return;
        if (attempt) logger().info('notes.load.recovered', { attempts: attempt });
        setLoadIssue(null);
        setNotes(list.notes.toSorted((a, b) => b.updated_time - a.updated_time));
        setNotebooks(folders.notebooks);
      }).catch(error => {
        if (controller.signal.aborted || error?.name === 'AbortError') return;
        attempt += 1;
        const status = error?.status ?? null;
        logger().warn('notes.load.failed', { status, attempt });
        if (status === 503 && Array.isArray(error.body?.missing) && error.body.missing.length) {
          setNotes(null);
          setLoadIssue({ kind: 'setup', missing: error.body.missing });
        } else if (status === 401) {
          setNotes(null);
          setLoadIssue({ kind: 'auth' });
        } else {
          setLoadIssue({ kind: 'reconnecting' });
          timer = setTimeout(load, RETRY_SECONDS[Math.min(attempt - 1, RETRY_SECONDS.length - 1)] * 1000);
        }
      });
    };
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [query, revision]);

  useEffect(() => () => readRequest.current?.abort(), []);

  const dirty = draft && Object.keys(draft).some(key => draft[key] !== originalDraft.current?.[key]);
  useEffect(() => {
    if (!dirty) return;
    const warn = event => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function leaveEditor() {
    return !dirty || window.confirm('Discard unsaved changes?');
  }

  function editDraft(initial) {
    originalDraft.current = initial;
    setDraft(initial);
  }

  function resetReader() {
    readRequest.current?.abort();
    setOpening(null);
    setActionError(null);
    setDetailError(null);
  }

  useEffect(() => {
    if (!notebooks || busy || handledCapture.current === locationKey) return;
    const capture = captureDraft(searchParams, notebooks);
    if (!capture) return;
    handledCapture.current = locationKey;
    if (!leaveEditor()) return;
    resetReader();
    setNote(null);
    originalDraft.current = null;
    setDraft(capture);
    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('new');
    setSearchParams(cleaned, { replace: true });
  }, [notebooks, busy, dirty, locationKey, searchParams, setSearchParams]);

  async function openNote(id) {
    if (!leaveEditor()) return;
    resetReader();
    setDraft(null);
    setNote(null);
    setOpening(id);
    const controller = new AbortController();
    readRequest.current = controller;
    try {
      const result = await DaylightAPI(notePath(id), {}, 'GET', { signal: controller.signal });
      if (!controller.signal.aborted) setNote(result);
    } catch (error) {
      if (!controller.signal.aborted) setDetailError({ error, id });
    } finally {
      if (!controller.signal.aborted) setOpening(null);
    }
  }

  function newNote() {
    if (!leaveEditor()) return;
    resetReader();
    setNote(null);
    editDraft({ title: '', body: '', parent_id: folder || notebooks?.[0]?.id || '' });
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await DaylightAPI(note ? notePath(note.id) : base, draft, note ? 'PUT' : 'POST');
      setNote(saved);
      setDraft(null);
      setRevision(value => value + 1);
    } catch (error) {
      setActionError(error);
    } finally {
      setBusy(false);
    }
  }

  async function trash() {
    if (busy || !window.confirm(`Move “${note.title}” to Joplin Trash?`)) return;
    setBusy(true);
    setActionError(null);
    try {
      await DaylightAPI(notePath(note.id), {}, 'DELETE');
      setNote(null);
      setRevision(value => value + 1);
    } catch (error) {
      setActionError(error);
    } finally {
      setBusy(false);
    }
  }

  const notebookName = id => notebooks?.find(item => item.id === id)?.title;
  const notebookOptions = (notebooks ?? []).map(item => <option key={item.id} value={item.id}>
    {item.parent_id && notebookName(item.parent_id) ? `${notebookName(item.parent_id)} / ` : ''}{item.title}
  </option>);
  const visibleNotes = notes?.filter(item => !folder || item.parent_id === folder);
  const source = note?.source_url && URL.canParse(note.source_url) ? new URL(note.source_url) : null;
  const sourceHref = source && ['http:', 'https:'].includes(source.protocol) ? source.href : null;

  return <AppChrome title="Notes"><section className="notes-app" aria-label="Joplin notes">
    <aside className="notes-app__list">
      <form onSubmit={event => { event.preventDefault(); setQuery(search.trim()); }}>
        <label>Search notes<input type="search" value={search} onChange={event => {
          setSearch(event.target.value);
          if (!event.target.value) setQuery('');
        }} /></label>
        <Button type="submit" density="compact">Search</Button>
      </form>
      <Select aria-label="Filter by notebook" value={folder} onChange={event => setFolder(event.target.value)}>
        <option value="">All notebooks</option>
        {notebookOptions}
      </Select>
      <Button onClick={newNote} disabled={!notebooks?.length || busy}>New note</Button>
      {loadIssue?.kind === 'setup' ? <EmptyState title="Notes isn't connected yet"
          hint={`Still needed: ${missingWords(loadIssue.missing)}.`}
          action={{ label: 'Check again', onClick: () => setRevision(value => value + 1) }} />
        : loadIssue?.kind === 'auth' ? <>
          <EmptyState title="Sign in to open Notes" />
          <LoginScreen onLogin={() => setRevision(value => value + 1)} />
        </>
        : <>
          {loadIssue?.kind === 'reconnecting' && <p role="status" className="notes-app__reconnecting">Reconnecting…</p>}
          {!visibleNotes ? (loadIssue ? null : <LoadingState label="notes" />)
        : !visibleNotes.length ? (query || folder
          ? <EmptyState title="No notes found" />
          : <EmptyState title="No notes yet" hint="Press New note to write your first one." />)
        : <ul>{visibleNotes.map(item => <li key={item.id}>
          <Button bare disabled={busy} aria-current={note?.id === item.id ? 'true' : undefined} onClick={() => openNote(item.id)}>
            <strong>{item.title || 'Untitled'}</strong>
            <small>{[notebookName(item.parent_id), item.updated_time ? new Date(item.updated_time).toLocaleDateString() : ''].filter(Boolean).join(' · ')}</small>
          </Button>
        </li>)}</ul>}
        </>}
    </aside>
    <div className="notes-app__reader">
      {actionError && <p role="alert">{actionError.message}</p>}
      {draft ? <form onSubmit={save}>
        <label>Title<input required value={draft.title} disabled={busy}
          onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>Notebook<Select required value={draft.parent_id} disabled={busy}
          onChange={event => setDraft({ ...draft, parent_id: event.target.value })}>
          <option value="">Choose a notebook</option>
          {notebookOptions}
        </Select></label>
        <label>Markdown<textarea rows={14} value={draft.body} disabled={busy}
          onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
        <div className="notes-app__actions">
          <Button type="submit" busy={busy} disabled={!draft.title.trim() || !draft.parent_id}>Save</Button>
          <Button variant="secondary" disabled={busy} onClick={() => {
            if (leaveEditor()) { setDraft(null); setActionError(null); }
          }}>Cancel</Button>
        </div>
      </form> : opening ? <LoadingState label="note" />
        : detailError ? <ErrorState label="Note" error={detailError.error} onRetry={() => openNote(detailError.id)} />
        : note ? <article>
          <h2>{note.title || 'Untitled'}</h2>
          {notebookName(note.parent_id) && <p>{notebookName(note.parent_id)}</p>}
          {sourceHref && <p><a href={sourceHref} target="_blank" rel="noreferrer">Source</a></p>}
          <div className="notes-app__actions">
            <Button disabled={busy} onClick={() => {
              setActionError(null);
              editDraft({ title: note.title ?? '', body: note.body ?? '', parent_id: note.parent_id ?? '' });
            }}>Edit</Button>
            <Button variant="secondary" busy={busy} onClick={trash}>Move to Trash</Button>
          </div>
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{note.body}</ReactMarkdown>
        </article> : <EmptyState title="Select a note" />}
    </div>
  </section></AppChrome>;
}
