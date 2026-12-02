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
 * A film can start empty, or from its text subtitles (ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md):
 * a filter-worker run reads them into its first parts while its page shows the run.
 */
const logger = createAppLogger('admin').child('content-filter');
const API = 'api/v1/content-filter';
const SEARCH_MS = 250;
const READ_ENDED = new Set(['failed', 'interrupted']);
const name = (m) => (m.year ? `${m.title} (${m.year})` : m.title);

export function StartFilter() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [movies, setMovies] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  // A refusal belongs to the film it was for: { rk, text }.
  const [refused, setRefused] = useState(null);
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

  const filmPath = (m) => `/admin/content/filter/${encodeURIComponent(m.ratingKey)}`;
  const start = async (m) => {
    setBusy(`${m.ratingKey}:empty`); setNotice(null); setRefused(null);
    try {
      await DaylightAPI(`${API}/${encodeURIComponent(m.ratingKey)}/start`, {}, 'POST');
      logger.info('content_filter.library.film_started', { rk: m.ratingKey, title: m.title, year: m.year ?? null });
      navigate(filmPath(m));
    } catch (err) {
      logger.warn('content_filter.library.film_start_failed', { rk: m.ratingKey, error: err.message });
      setRefused({ rk: m.ratingKey, text: plainError(err) });
    } finally { setBusy(null); }
  };
  const readSubtitles = async (m) => {
    setBusy(`${m.ratingKey}:subtitles`); setNotice(null); setRefused(null);
    try {
      const res = await DaylightAPI(`${API}/${encodeURIComponent(m.ratingKey)}/start`, { from: 'subtitles' }, 'POST');
      logger.info('content_filter.library.subtitles_started', { rk: m.ratingKey, streams: res?.run?.subtitle?.streamIds ?? null });
      navigate(filmPath(m));
    } catch (err) {
      logger.warn('content_filter.library.subtitles_refused', { rk: m.ratingKey, error: err.message });
      setRefused({ rk: m.ratingKey, text: plainError(err) });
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
          <Text size="xs" c="dimmed">For a film with no filter: start it empty and add its parts by hand on its page (/ at a moment), or read its subtitles for a first list of parts.</Text>
          {movies && !movies.length ? <Text size="sm">No Plex film by that name.</Text> : null}
          {(movies || []).map((m) => (
            <div key={m.ratingKey} role="group" aria-label={name(m)} className="cf-start-filter__film">
              {m.hasFilter ? <Anchor component={Link} to={filmPath(m)} size="sm">{`${name(m)}: has a filter`}</Anchor> : (
                <Group gap="xs" wrap="nowrap">
                  <Text size="sm" className="cf-start-filter__name">{name(m)}</Text>
                  {m.reading
                    // Being read, or a read that ended without a list (failed, interrupted): its page has the run or the error.
                    ? <Anchor component={Link} to={filmPath(m)} size="sm">{READ_ENDED.has(m.readStatus) ? 'Subtitles not read' : 'Reading its subtitles'}</Anchor>
                    : (
                      <>
                        <Button size="compact-sm" variant="light" loading={busy === `${m.ratingKey}:empty`} disabled={Boolean(busy)} onClick={() => start(m)}>Start empty</Button>
                        <Button size="compact-sm" variant="light" loading={busy === `${m.ratingKey}:subtitles`} disabled={Boolean(busy)} onClick={() => readSubtitles(m)}>Read its subtitles</Button>
                      </>
                    )}
                </Group>
              )}
              {refused?.rk === m.ratingKey ? <Text size="sm" role="status" c="orange">{refused.text}</Text> : null}
            </div>
          ))}
          {notice ? <Text size="sm" role="status">{notice}</Text> : null}
        </Stack>
      ) : null}
    </Stack>
  );
}

export default StartFilter;
