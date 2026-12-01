import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Anchor, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { DaylightAPI } from '../../../lib/api.mjs';
import { createAppLogger } from '../../../lib/ui/index.js';
import { plainError } from './RowEditor.jsx';

/**
 * Library -> "Start a filter" (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md):
 * find a Plex film that has no cue list and start one for it, then add its parts by hand on its page.
 * The search reads the library's own Plex movie snapshot (GET library/plex-movies).
 */
const logger = createAppLogger('admin').child('content-filter');
const API = 'api/v1/content-filter';
const SEARCH_MS = 250;
const name = (m) => (m.year ? `${m.title} (${m.year})` : m.title);

export function StartFilter() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [movies, setMovies] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const asked = useRef(0);
  useEffect(() => {
    const needle = q.trim();
    if (needle.length < 2) { setMovies(null); return undefined; }
    const n = ++asked.current;
    const timer = setTimeout(async () => {
      try {
        const res = await DaylightAPI(`${API}/library/plex-movies?q=${encodeURIComponent(needle)}`);
        if (n === asked.current) setMovies(res?.movies || []);
      } catch (err) { if (n === asked.current) setNotice(plainError(err)); }
    }, SEARCH_MS);
    return () => clearTimeout(timer);
  }, [q]);

  const start = async (m) => {
    setBusy(m.ratingKey); setNotice(null);
    try {
      await DaylightAPI(`${API}/${encodeURIComponent(m.ratingKey)}/start`, {}, 'POST');
      logger.info('content_filter.library.film_started', { rk: m.ratingKey, title: m.title, year: m.year ?? null });
      navigate(`/admin/content/filter/${encodeURIComponent(m.ratingKey)}`);
    } catch (err) {
      logger.warn('content_filter.library.film_start_failed', { rk: m.ratingKey, error: err.message });
      setNotice(plainError(err));
    } finally { setBusy(null); }
  };

  return (
    <Stack gap="xs" className="cf-start-filter">
      <Group gap="xs">
        <Button size="xs" variant="light" leftSection={<IconPlus size={14} aria-hidden="true" />} aria-expanded={open} onClick={() => setOpen((o) => !o)}>Start a filter</Button>
      </Group>
      {open ? (
        <Stack gap="xs" className="cf-start-filter__panel">
          <TextInput size="xs" autoFocus label="Find a Plex film" placeholder="Title" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
          <Text size="xs" c="dimmed">For a film with no filter: start one here, then add its parts by hand on its page (/ at a moment).</Text>
          {movies && !movies.length ? <Text size="sm">No Plex film by that name.</Text> : null}
          {(movies || []).map((m) => (
            <Group key={m.ratingKey} gap="xs" wrap="nowrap">
              {m.hasFilter
                ? <Anchor component={Link} to={`/admin/content/filter/${encodeURIComponent(m.ratingKey)}`} size="sm">{`${name(m)}: has a filter`}</Anchor>
                : <Button size="compact-sm" variant="subtle" loading={busy === m.ratingKey} disabled={Boolean(busy)} onClick={() => start(m)}>{name(m)}</Button>}
            </Group>
          ))}
          {notice ? <Text size="sm" role="status">{notice}</Text> : null}
        </Stack>
      ) : null}
    </Stack>
  );
}

export default StartFilter;
