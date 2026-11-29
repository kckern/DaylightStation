/**
 * One settings area, edited as a draft. Shared by every area form:
 *
 *   load    GET settings → the form edits a local copy of this area's keys
 *           (from the open draft when it is current, else the live market);
 *           keys running on a default say so, with the default value.
 *   Preview POST settings/draft {area, patch} → errors (on their fields and
 *           listed), the changed paths, every rate now, every price today and
 *           on Saturday, and how many packages the draft reprices now.
 *   Save    the latest edits are drafted first, then POST settings/save.
 *           STALE_DRAFT → reload; CONFIG_INVALID → the errors; PRECONDITION →
 *           the server's message; reloaded: false → restart to apply;
 *           restartNeeded → the job timers it changed apply after a restart.
 *   Discard DELETE settings/draft.
 *   History the saved copies, each with Rollback (confirmed).
 *
 * `Form` gets { value, onChange, ctx } — `value` is this area's keys,
 * `ctx` the whole market as it would be with them (for id pickers).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, Drawer, Group, List, Stack, Table, Text,
} from '@mantine/core';
import { ConfirmModal } from '@/lib/ui/ConfirmModal.jsx';
import { LoadingState, ErrorState } from '@/lib/ui/states.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import { Amount, formatWhen, notifyFail, notifyOk, useLoad, usePageLogger } from '../components.jsx';
import { SettingsFormContext } from './fields.jsx';

const pick = (market, keys) => Object.fromEntries(keys.filter((k) => market?.[k] !== undefined).map((k) => [k, structuredClone(market[k])]));
/** The patch: every key of the area, `null` for one the form removed. */
const patchOf = (value, keys) => Object.fromEntries(keys.map((k) => [k, value[k] === undefined ? null : value[k]]));
const inArea = (keys) => (path) => keys.some((k) => path === k || path.startsWith(`${k}.`) || path.startsWith(`${k}[`));

/** Offers whose price today differs between the live settings and the draft. */
export function repricedOffers(preview, live) {
  if (!preview || !live) return [];
  const key = (p) => `${p.offer}\u0000${p.currency}`;
  const now = new Map((live.prices || []).map((p) => [key(p), p.today]));
  const next = new Map((preview.prices || []).map((p) => [key(p), p.today]));
  const offers = new Set();
  for (const k of new Set([...now.keys(), ...next.keys()])) {
    if ((now.get(k) ?? null) !== (next.get(k) ?? null)) offers.add(k.split('\u0000')[0]);
  }
  return [...offers];
}

function PreviewTables({ preview }) {
  return (
    <Stack gap="sm">
      {(preview.rates || []).length > 0 && (
        <Table withTableBorder aria-label="Rates now">
          <Table.Thead><Table.Tr><Table.Th>Rate</Table.Th><Table.Th>Kind</Table.Th><Table.Th>Value now</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {preview.rates.map((r) => (
              <Table.Tr key={r.id}>
                <Table.Td><code>{r.id}</code></Table.Td>
                <Table.Td>{r.kind || '—'}</Table.Td>
                <Table.Td>{r.error ? <Text size="sm" c="red">{r.error}</Text> : String(r.value)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {(preview.prices || []).length > 0 && (
        <Table withTableBorder aria-label="Prices">
          <Table.Thead><Table.Tr><Table.Th>Offer</Table.Th><Table.Th>Today</Table.Th><Table.Th>Saturday</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {preview.prices.map((p) => (
              <Table.Tr key={`${p.offer}-${p.currency}`}>
                <Table.Td>{p.label}</Table.Td>
                {p.error ? <Table.Td colSpan={2}><Text size="sm" c="red">{p.error}</Text></Table.Td> : (
                  <>
                    <Table.Td>{p.today == null ? '—' : <Amount currency={p.currency} n={p.today} />}</Table.Td>
                    <Table.Td>{p.saturday == null ? '—' : <Amount currency={p.currency} n={p.saturday} />}</Table.Td>
                  </>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}

function HistoryDrawer({ opened, onClose, onRolledBack, logger }) {
  const { loading, value, error, reload } = useLoad(() => (opened ? economyAdminApi.settings.history() : Promise.resolve({ ok: true, value: null })), [opened]);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const rollback = async () => {
    setBusy(true);
    logger.info('economy.admin.settings.rollback', { n: confirm.n });
    const r = await economyAdminApi.settings.rollback(confirm.n);
    setBusy(false);
    if (!r.ok) { logger.warn('economy.admin.settings.rollback.refused', { n: confirm.n, code: r.code }); notifyFail('Not rolled back', r); return; }
    setConfirm(null);
    onRolledBack(r.value, confirm.n);
  };
  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="md" title="Saved settings">
      {loading && !value ? <LoadingState label="history" /> : error ? <ErrorState label="The history" error={error} onRetry={reload} /> : (
        (value || []).length === 0 ? <Text size="sm">Nothing saved from the Admin yet.</Text> : (
          <Table aria-label="Settings history">
            <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>Saved</Table.Th><Table.Th>What</Table.Th><Table.Th /></Table.Tr></Table.Thead>
            <Table.Tbody>
              {value.map((h) => (
                <Table.Tr key={h.n}>
                  <Table.Td>{h.n}</Table.Td>
                  <Table.Td><Text size="sm">{formatWhen(h.savedAt)}</Text><Text size="xs" c="dimmed">{h.actor || '—'}</Text></Table.Td>
                  <Table.Td><Text size="xs">{h.summary}</Text></Table.Td>
                  <Table.Td><Button size="xs" variant="light" onClick={() => setConfirm(h)}>Rollback</Button></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )
      )}
      <ConfirmModal opened={!!confirm} onClose={() => setConfirm(null)} onConfirm={rollback} loading={busy}
        title="Roll back the settings?" confirmLabel="Roll back"
        message={confirm ? `Write copy ${confirm.n} (${confirm.summary}) back as the live settings. Any open draft is discarded; the current settings are kept as a new copy first.` : ''} />
    </Drawer>
  );
}

export default function AreaForm({ area, title, keys, Form }) {
  const logger = usePageLogger(`settings-${area}`);
  const { loading, value: s, error, reload } = useLoad(() => economyAdminApi.settings.get(), [area]);
  const [local, setLocal] = useState(null);
  const [dirty, setDirty] = useState(false);       // edited since the last preview
  const [result, setResult] = useState(null);      // the last draft answer
  const [errors, setErrors] = useState([]);
  const [refusal, setRefusal] = useState(null);    // { kind: 'stale' | 'precondition' | 'other', message }
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(null);
  const [history, setHistory] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Counts edits, so a preview that answers after a later edit does not mark
  // that edit as previewed.
  const edits = useRef(0);

  useEffect(() => { logger.info('economy.admin.settings.mounted', { area }); }, [logger, area]);

  // The draft is the starting point when it is current (it already holds
  // this area's earlier edits); a stale draft is ignored by the server.
  const base = useMemo(() => (s ? (s.draft && !s.draft.stale ? s.draft.market : s.market) : null), [s]);
  useEffect(() => {
    if (!base) return;
    setLocal(pick(base, keys)); setDirty(false);
  }, [base, keys]);

  if (loading && !s) return <LoadingState label={`${title} settings`} />;
  if (error) return <ErrorState label={`The ${title} settings`} error={error} onRetry={reload} />;
  if (!local) return <LoadingState label={`${title} settings`} />;

  const ctx = { ...base, ...local };
  const mine = inArea(keys);
  const defaultsUsed = (s.resolved?.defaultsUsed || []).filter(mine);
  const liveErrors = (s.resolved?.errors || []).filter((e) => mine(e.path));
  const shownErrors = result || errors.length ? errors : liveErrors;

  const onChange = (next) => { edits.current += 1; setLocal(next); setDirty(true); setSaved(null); };

  const STALE = 'Someone saved since you started — reload.';

  /** Draft the form as it is now → { value, current } (current: no edit landed meanwhile), or null. */
  const preview = async () => {
    setBusy('preview'); setRefusal(null);
    const startedAt = edits.current;
    logger.info('economy.admin.settings.preview', { area, baseRevision: s.revision });
    const r = await economyAdminApi.settings.draft(area, patchOf(local, keys), s.revision);
    setBusy(null);
    if (!r.ok) {
      logger.warn('economy.admin.settings.preview.refused', { area, code: r.code });
      setRefusal(r.code === 'STALE_DRAFT' ? { kind: 'stale', message: STALE } : { kind: 'other', message: r.message });
      return null;
    }
    const current = edits.current === startedAt;
    setResult(r.value); setErrors(r.value.errors || []);
    if (current) setDirty(false);
    logger.debug('economy.admin.settings.previewed', { area, valid: r.value.valid, changed: r.value.changed?.length ?? 0, current });
    return { value: r.value, current };
  };

  const save = async () => {
    let drafted = result;
    if (dirty || !result) {
      const p = await preview();
      if (!p) return;
      if (!p.current) { setRefusal({ kind: 'other', message: 'You edited while the preview ran. Preview again, then save.' }); return; }
      drafted = p.value;
    }
    if (!drafted.valid) { setRefusal({ kind: 'other', message: 'Fix the errors before saving.' }); return; }
    setBusy('save'); setRefusal(null);
    logger.info('economy.admin.settings.save', { area, changed: drafted.changed });
    const r = await economyAdminApi.settings.save();
    setBusy(null);
    if (!r.ok) {
      logger.warn('economy.admin.settings.save.refused', { area, code: r.code });
      if (r.code === 'STALE_DRAFT') setRefusal({ kind: 'stale', message: STALE });
      else if (r.code === 'CONFIG_INVALID') { setErrors(r.details?.errors || []); setRefusal({ kind: 'other', message: r.message }); }
      else if (r.code === 'PRECONDITION') setRefusal({ kind: 'precondition', message: r.message });
      else setRefusal({ kind: 'other', message: r.message });
      return;
    }
    logger.info('economy.admin.settings.saved', { area, revision: r.value.revision, historyNumber: r.value.historyNumber, reloaded: r.value.reloaded, restartNeeded: !!r.value.restartNeeded });
    notifyOk('Settings saved', `Copy ${r.value.historyNumber} keeps the settings before this save.`);
    setResult(null); setErrors([]);
    setSaved(r.value);
    reload();
  };

  const discard = async () => {
    setConfirmDiscard(false);
    setBusy('discard');
    logger.info('economy.admin.settings.discard', { area });
    const r = await economyAdminApi.settings.discard();
    setBusy(null);
    if (!r.ok) { notifyFail('Draft not discarded', r); return; }
    setResult(null); setErrors([]); setRefusal(null); setSaved(null);
    reload();
  };

  const reloadFresh = () => { setResult(null); setErrors([]); setRefusal(null); setSaved(null); reload(); };

  const repriced = repricedOffers(result?.preview, result?.live);
  const draft = s.draft;

  return (
    <SettingsFormContext.Provider value={{ errors: shownErrors, defaultsUsed, defaults: s.resolved?.config || {} }}>
      <Stack gap="md" className={`economy-admin-settings economy-admin-settings-${area}`}>
        {draft && (
          <Alert color={draft.stale ? 'orange' : 'blue'} title={draft.stale ? 'An old draft is open' : 'A draft is open'}>
            {draft.stale
              ? `${draft.actor || 'Someone'} started a draft (${(draft.areas || []).join(', ')}) at ${formatWhen(draft.at)}, before the settings last changed. It cannot be saved; your next Preview starts again from the live settings.`
              : `Draft by ${draft.actor || 'someone'} since ${formatWhen(draft.at)} (${(draft.areas || []).join(', ')}). This form starts from it, and Save saves the whole draft.`}
          </Alert>
        )}

        {defaultsUsed.length > 0 && (
          <Alert color="gray" title="On default">
            <List size="xs">{defaultsUsed.map((p) => <List.Item key={p}><code>{p}</code></List.Item>)}</List>
          </Alert>
        )}

        {shownErrors.length > 0 && (
          <Alert color="red" title={result || errors.length ? 'The draft has errors' : 'The live settings have errors'}>
            <List size="sm" aria-label="Errors">{shownErrors.map((e, i) => <List.Item key={`${e.path}-${i}`}><code>{e.path}</code>: {e.message}</List.Item>)}</List>
          </Alert>
        )}

        <Form value={local} onChange={onChange} ctx={ctx} />

        {refusal && (
          <Alert color={refusal.kind === 'stale' ? 'orange' : 'red'} title={refusal.kind === 'stale' ? 'Not saved' : 'Not done'}>
            <Stack gap="xs">
              <Text size="sm">{refusal.message}</Text>
              {refusal.kind === 'stale' && <Group><Button size="xs" onClick={reloadFresh}>Reload</Button></Group>}
            </Stack>
          </Alert>
        )}

        {saved?.restartNeeded && (
          <Alert color="yellow" title="Restart to apply some of this" data-testid="restart-needed">
            Saved. {(saved.restartKeys || []).join(', ')} {(saved.restartKeys || []).length === 1 ? 'is' : 'are'} read when the backend starts, so {(saved.restartKeys || []).length === 1 ? 'it applies' : 'they apply'} after a restart.
          </Alert>
        )}
        {saved && (saved.reloaded === false ? (
          <Alert color="yellow" title="Saved, but not applied">Saved, but the server did not reload it — restart to apply.</Alert>
        ) : (
          <Alert color="green" title="Saved">Saved (copy {saved.historyNumber}{saved.changed?.length ? `: ${saved.changed.join(', ')}` : ''}).</Alert>
        ))}

        {result && (
          <Stack component="section" gap="sm" aria-label="Preview">
            <Group gap="xs">
              <Text size="sm" fw={600}>Changes:</Text>
              {(result.changed || []).length === 0 ? <Text size="sm">none</Text>
                : result.changed.map((p) => <Badge key={p} variant="light" data-changed={p}>{p}</Badge>)}
              {dirty && <Badge color="orange">edited since this preview</Badge>}
            </Group>
            {repriced.length > 0 && (
              <Alert color="yellow" title="Prices change">
                This changes what {repriced.length} {repriced.length === 1 ? 'package costs' : 'packages cost'} now.
              </Alert>
            )}
            {result.preview && <PreviewTables preview={result.preview} />}
          </Stack>
        )}

        <Group>
          <Button variant="default" onClick={preview} loading={busy === 'preview'} disabled={!!busy && busy !== 'preview'}>Preview</Button>
          <Button onClick={save} loading={busy === 'save'} disabled={!!busy && busy !== 'save'}>Save</Button>
          <Button variant="subtle" color="red" onClick={() => setConfirmDiscard(true)} loading={busy === 'discard'} disabled={!(draft || result) || (!!busy && busy !== 'discard')}>Discard draft</Button>
          <Button variant="subtle" onClick={() => setHistory(true)}>History</Button>
        </Group>

        <ConfirmModal opened={confirmDiscard} onClose={() => setConfirmDiscard(false)} onConfirm={discard}
          title="Discard the draft?" confirmLabel="Discard"
          message={`This discards every area's edits in the draft${draft?.areas?.length ? ` (${draft.areas.join(', ')})` : ''}, not only ${title}. The live settings stay as they are.`} />

        <HistoryDrawer opened={history} onClose={() => setHistory(false)} logger={logger}
          onRolledBack={(v, n) => {
            setHistory(false);
            if (v?.reloaded === false) notifyFail('Rolled back, but not applied', { message: 'The server did not reload it — restart to apply.' });
            else if (v?.restartNeeded) notifyOk('Rolled back', `Copy ${n} is live again; ${(v.restartKeys || []).join(', ')} applies after a restart.`);
            else notifyOk('Rolled back', `Copy ${n} is live again.`);
            reloadFresh();
          }} />
      </Stack>
    </SettingsFormContext.Provider>
  );
}
