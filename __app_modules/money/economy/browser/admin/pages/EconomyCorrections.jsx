/**
 * Economy Admin: correction batches. One form per kind (Adjust, Reverse,
 * Backfill, Reprice) plans a batch; the preview lists every child's lines
 * (with the study week), what a clawback writes off and the totals; Apply
 * posts it (a second confirm over the threshold). Below, every batch, newest
 * first, with Undo for an applied one and a drawer with the whole batch.
 *
 * The Earning what-if links here with ?kind=backfill|reprice&week=…&person=…;
 * the form starts from those. The server's refusals are shown as it words
 * them; PRECONDITION (backfill and reprice before the ledger is on the
 * journal) also says what to switch.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Alert, Anchor, Badge, Button, Code, CloseButton, Drawer, Group, Modal, MultiSelect, NumberInput,
  Select, Stack, Switch, Table, Tabs, Text, TextInput, Textarea, Title,
} from '@mantine/core';
import { LoadingState, ErrorState, EmptyState } from '@/lib/ui/states.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import {
  Amounts, ApplyCorrection, BatchPreview, LedgerNotSwitchedBanner, batchGrandTotals, formatWhen, journalNotLive, notifyFail, notifyOk,
  rosterKids, useLoad, usePageLogger,
} from '../components.jsx';

const KINDS = [
  { value: 'adjust', label: 'Adjust' },
  { value: 'reverse', label: 'Reverse' },
  { value: 'backfill', label: 'Backfill' },
  { value: 'reprice', label: 'Reprice' },
];
const KIND_IDS = KINDS.map((k) => k.value);
/** Until the settings load (or when they will not), the two coins every household has. */
const FALLBACK_CURRENCIES = { gold: { precision: 6 }, silver: { precision: 0 } };

/** The configured currencies (resolved market config) → { id: { precision } }. */
export function currenciesFrom(settings) {
  const c = settings?.resolved?.config?.currencies || settings?.market?.currencies;
  return c && typeof c === 'object' && Object.keys(c).length ? c : FALLBACK_CURRENCIES;
}
const TRANCHES = ['earned', 'gift', 'purchased', 'returns', 'migrated'].map((t) => ({ value: t, label: t }));
const STATUS_COLOR = { planned: 'gray', applied: 'green', undone: 'orange' };
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/** The form's starting values from the query string (the Earning page's links). */
export function prefillFromQuery(params) {
  const kind = params.get('kind');
  return {
    kind: KIND_IDS.includes(kind) ? kind : 'adjust',
    weeks: params.getAll('week').filter(isDay),
    people: params.getAll('person').filter(Boolean),
    txnId: params.get('txn') || '',
  };
}

/** The plan request for the form as it stands. */
export function planBody(kind, f) {
  const reason = f.reason.trim();
  if (kind === 'adjust') return { kind, person: f.person, currency: f.currency, delta: Number(f.delta), tranche: f.tranche || null, reason };
  if (kind === 'reverse') return { kind, txnId: f.txnId.trim(), reason };
  return { kind, weeks: f.weeks, people: f.people.length ? f.people : undefined, reason };
}

function canPlan(kind, f) {
  if (!f.reason.trim()) return false;
  if (kind === 'adjust') return !!f.person && f.delta !== '' && Number(f.delta) !== 0 && Number.isFinite(Number(f.delta));
  if (kind === 'reverse') return !!f.txnId.trim();
  return f.weeks.length > 0;
}

/** Why backfill and reprice are refused before the ledger switch. */
function PreconditionNote({ r }) {
  if (r?.code !== 'PRECONDITION') return null;
  return (
    <Text size="sm">
      Backfill and reprice read what each child was paid from the household journal. Until the ledger is switched
      to the journal (a config edit and a restart, step 3 of the <Anchor component={Link} to="/admin/economy/rollout">Rollout</Anchor>),
      that figure would read too low, so the server refuses them.
    </Text>
  );
}

function WeeksPicker({ weeks, onChange }) {
  const [day, setDay] = useState('');
  const add = () => {
    if (!isDay(day) || weeks.includes(day)) return;
    onChange([...weeks, day].sort());
    setDay('');
  };
  return (
    <Stack gap={4}>
      <Group align="flex-end" gap="xs">
        <TextInput label="Week (any study day in it)" type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
        <Button variant="default" onClick={add} disabled={!isDay(day)}>Add week</Button>
      </Group>
      <Group gap="xs" aria-label="Weeks">
        {weeks.length === 0 ? <Text size="sm" c="dimmed">No weeks yet.</Text> : weeks.map((w) => (
          <Badge key={w} variant="light" size="lg" data-week={w}
            rightSection={<CloseButton size="xs" aria-label={`Remove ${w}`} onClick={() => onChange(weeks.filter((x) => x !== w))} />}>
            {w}
          </Badge>
        ))}
      </Group>
    </Stack>
  );
}

function KindForm({ kind, form, set, personOptions, currencies }) {
  const reason = (
    <Textarea label="Reason" value={form.reason} onChange={(e) => set({ reason: e.currentTarget.value })} autosize minRows={2} />
  );
  if (kind === 'adjust') {
    return (
      <Stack gap="sm">
        <Group align="flex-end" gap="sm" wrap="wrap">
          <Select label="Child" data={personOptions} value={form.person || null} searchable onChange={(v) => set({ person: v || '' })} />
          <Select label="Coin" data={Object.keys(currencies).map((c) => ({ value: c, label: c }))} value={form.currency} allowDeselect={false}
            onChange={(v) => set({ currency: v || form.currency })} />
          <NumberInput label="Amount (− takes away)" value={form.delta} onChange={(v) => set({ delta: v })}
            decimalScale={Number.isInteger(currencies[form.currency]?.precision) ? currencies[form.currency].precision : 6} />
          <Select label="Tranche" data={TRANCHES} value={form.tranche} allowDeselect={false} onChange={(v) => set({ tranche: v || 'earned' })} />
        </Group>
        {reason}
      </Stack>
    );
  }
  if (kind === 'reverse') {
    return (
      <Stack gap="sm">
        <TextInput label="Transaction id" value={form.txnId} onChange={(e) => set({ txnId: e.currentTarget.value })} />
        <Text size="sm" c="dimmed">
          Pick it from the <Anchor component={Link} to="/admin/economy/ledger">Ledger</Anchor>: a row there opens the transaction with Reverse….
        </Text>
        {reason}
      </Stack>
    );
  }
  return (
    <Stack gap="sm">
      <WeeksPicker weeks={form.weeks} onChange={(weeks) => set({ weeks })} />
      <MultiSelect label="Children" description="Leave empty for every child" data={personOptions} value={form.people}
        searchable clearable onChange={(people) => set({ people })} />
      <Text size="sm" c="dimmed">
        {kind === 'backfill' ? 'Backfill pays through the weekly payout: only the earning lines it has not paid yet, each once.' : (
          'Reprice pays what the payout still owes, then takes back each week paid over the current rules: whole silver first, then gold at the week-close rate, '
          + 'never below zero. What neither covers is written off and not posted.'
        )}
      </Text>
      {reason}
    </Stack>
  );
}

function BatchDrawer({ batch, names, onClose }) {
  return (
    <Drawer opened={!!batch} onClose={onClose} position="right" size="lg" title={batch ? `${batch.kind} · ${batch.id}` : ''}>
      {batch && (
        <Stack gap="md">
          <Group gap="xs">
            <Badge color={STATUS_COLOR[batch.status] || 'gray'}>{batch.status}</Badge>
            <Text size="sm">{formatWhen(batch.createdAt)} by {batch.actor}</Text>
          </Group>
          {batch.reason && <Text size="sm">{batch.reason}</Text>}
          {batch.txnId && <Text size="sm">Transaction <code>{batch.txnId}</code></Text>}
          {batch.weeks?.length > 0 && <Text size="sm">Weeks: {batch.weeks.join(', ')}</Text>}
          <BatchPreview batch={batch} names={names} />
          {batch.appliedAt || batch.appliedBy ? <Text size="sm">Applied {formatWhen(batch.appliedAt)} by {batch.appliedBy}</Text> : null}
          {batch.undoneAt || batch.undoneBy ? <Text size="sm">Undone {formatWhen(batch.undoneAt)} by {batch.undoneBy}</Text> : null}
          <Stack gap={2}><Text size="sm" fw={500}>Whole batch</Text><Code block>{JSON.stringify(batch, null, 2)}</Code></Stack>
        </Stack>
      )}
    </Drawer>
  );
}

function UndoModal({ batch, names, onClose, onUndone, logger }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  useEffect(() => { setRefusal(null); setBusy(false); }, [batch?.id]);
  const undo = async () => {
    setBusy(true); setRefusal(null);
    logger.info('economy.admin.corrections.undo', { id: batch.id, kind: batch.kind });
    const r = await economyAdminApi.corrections.undo(batch.id);
    setBusy(false);
    if (r.ok) {
      if (r.value?.dryRun) notifyOk('Dry run', 'The market is not live, so nothing was posted.');
      else notifyOk('Correction undone');
      logger.info('economy.admin.corrections.undone', { id: batch.id, dryRun: !!r.value?.dryRun });
      onUndone(r.value);
      return;
    }
    logger.warn('economy.admin.corrections.undo-refused', { id: batch.id, code: r.code });
    setRefusal(r);
    notifyFail('Not undone', r);
  };
  return (
    <Modal opened={!!batch} onClose={onClose} title="Undo this correction?">
      {batch && (
        <Stack gap="sm">
          <Text size="sm">Posts the exact reversal of everything this batch posted, in one posting.</Text>
          <BatchPreview batch={batch} names={names} />
          {refusal && <Alert color="red" title="Not undone">{refusal.message}</Alert>}
          <Group>
            <Button color="red" loading={busy} onClick={undo}>Undo batch</Button>
            <Button variant="default" onClick={onClose}>Cancel</Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

function BatchList({ names, refreshKey, logger }) {
  const { loading, value, error, reload } = useLoad(() => economyAdminApi.corrections.list(), [refreshKey]);
  const [open, setOpen] = useState(null);
  const [undoing, setUndoing] = useState(null);
  const [showPlanned, setShowPlanned] = useState(false);
  const all = useMemo(() => [...(Array.isArray(value) ? value : value?.batches || [])]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))), [value]);
  const planned = all.filter((b) => b.status === 'planned').length;
  const batches = showPlanned ? all : all.filter((b) => b.status !== 'planned');
  const openBatch = (b) => { logger.debug('economy.admin.corrections.open', { id: b.id }); setOpen(b); };

  if (loading && !value) return <LoadingState label="the correction batches" />;
  if (error) return <ErrorState label="The correction batches" error={error} onRetry={reload} />;
  const toggle = (
    <Switch label={`Show planned (${planned})`} checked={showPlanned} onChange={(e) => setShowPlanned(e.currentTarget.checked)} />
  );
  if (!batches.length) return <Stack gap="xs">{planned > 0 && toggle}<EmptyState title="No corrections yet" /></Stack>;
  return (
    <>
      {planned > 0 && toggle}
      <Table highlightOnHover aria-label="Correction batches">
        <Table.Thead>
          <Table.Tr><Table.Th>Kind</Table.Th><Table.Th>By</Table.Th><Table.Th>Created</Table.Th><Table.Th>Status</Table.Th><Table.Th>Reason</Table.Th><Table.Th>Totals</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {batches.map((b) => (
            <Table.Tr key={b.id} data-batch={b.id} style={{ cursor: 'pointer' }} onClick={() => openBatch(b)}>
              <Table.Td>
                <Anchor component="button" type="button" aria-label={`Open ${b.kind} ${b.id}`}
                  onClick={(e) => { e.stopPropagation(); openBatch(b); }}>{b.kind}</Anchor>
              </Table.Td>
              <Table.Td>{b.actor}</Table.Td>
              <Table.Td><Text size="sm">{formatWhen(b.createdAt)}</Text></Table.Td>
              <Table.Td><Badge color={STATUS_COLOR[b.status] || 'gray'}>{b.status}</Badge></Table.Td>
              <Table.Td><Text size="sm">{b.reason || '—'}</Text></Table.Td>
              <Table.Td><Amounts values={batchGrandTotals(b)} signed /></Table.Td>
              <Table.Td>
                {b.status === 'applied' && (
                  <Button size="xs" color="red" variant="light" onClick={(e) => { e.stopPropagation(); setUndoing(b); }}>Undo</Button>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <BatchDrawer batch={open} names={names} onClose={() => setOpen(null)} />
      <UndoModal batch={undoing} names={names} logger={logger} onClose={() => setUndoing(null)}
        onUndone={() => { setUndoing(null); reload(); }} />
    </>
  );
}

const EMPTY_FORM = { person: '', currency: 'gold', delta: '', tranche: 'earned', reason: '', txnId: '', weeks: [], people: [] };

/** The form starts again whenever the query changes (another what-if link). */
export default function EconomyCorrections() {
  const [params] = useSearchParams();
  return <CorrectionsPage key={params.toString()} params={params} />;
}

function CorrectionsPage({ params }) {
  const logger = usePageLogger('corrections');
  const start = useMemo(() => prefillFromQuery(params), [params]);
  // Each plan request gets a number; an answer for an older one (the form changed since) is dropped.
  const seq = useRef(0);
  const [kind, setKind] = useState(start.kind);
  const [form, setForm] = useState(() => ({
    ...EMPTY_FORM,
    weeks: start.weeks,
    people: start.people,
    person: start.people[0] || '',
    txnId: start.txnId,
  }));
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [result, setResult] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const { value: overview } = useLoad(() => economyAdminApi.overview());
  const { value: settings } = useLoad(() => economyAdminApi.settings.get());
  const currencies = currenciesFrom(settings);
  // Before the ledger switch every correction is refused (PRECONDITION): say so and do not offer Preview.
  const notLive = journalNotLive(overview?.ledgerStore);
  const kids = rosterKids(overview);
  const names = Object.fromEntries(kids.map((k) => [k.person, k.name]));
  const personOptions = kids.map((k) => ({ value: k.person, label: k.name || k.person }));

  useEffect(() => { logger.info('economy.admin.corrections.mounted', { kind: start.kind, prefilled: start.weeks.length > 0 || start.people.length > 0 }); }, [logger, start]);

  const set = (patch) => { seq.current++; setBusy(false); setForm((f) => ({ ...f, ...patch })); setBatch(null); setRefusal(null); };
  const switchKind = (k) => { if (!k) return; seq.current++; setBusy(false); setKind(k); setBatch(null); setRefusal(null); setResult(null); };

  const preview = async () => {
    setBusy(true); setRefusal(null); setResult(null);
    const body = planBody(kind, form);
    logger.info('economy.admin.corrections.plan', { kind, weeks: body.weeks?.length, people: body.people?.length });
    const n = ++seq.current;
    const r = await economyAdminApi.corrections.plan(body);
    if (n !== seq.current) { logger.debug('economy.admin.corrections.plan-stale', { kind }); return; }
    setBusy(false);
    if (r.ok) { setBatch(r.value); return; }
    logger.warn('economy.admin.corrections.plan-refused', { kind, code: r.code });
    setRefusal(r);
  };

  const applied = (v) => {
    setResult(v || {});
    setBatch(null);
    setRefreshKey((n) => n + 1);
  };

  return (
    <Stack gap="md" className="economy-admin economy-admin-corrections">
      <Title order={2}>Corrections</Title>
      <LedgerNotSwitchedBanner ledgerStore={overview?.ledgerStore} />
      <Tabs value={kind} onChange={switchKind}>
        <Tabs.List>{KINDS.map((k) => <Tabs.Tab key={k.value} value={k.value}>{k.label}</Tabs.Tab>)}</Tabs.List>
      </Tabs>

      <KindForm kind={kind} form={form} set={set} personOptions={personOptions} currencies={currencies} />

      {refusal && (
        <Alert color="red" title="Cannot plan this correction">
          <Stack gap={4}><Text size="sm">{refusal.message}</Text><PreconditionNote r={refusal} /></Stack>
        </Alert>
      )}

      {batch ? (
        <ApplyCorrection batch={batch} names={names} logger={logger} onApplied={applied}
          onCancel={() => setBatch(null)} explainRefusal={(r) => <PreconditionNote r={r} />} />
      ) : (
        <Group><Button onClick={preview} loading={busy} disabled={notLive || !canPlan(kind, form)}
          title={notLive ? 'Corrections wait for the ledger switch' : undefined}>Preview</Button></Group>
      )}

      {result && (
        <Alert color={result.dryRun ? 'blue' : 'green'} title={result.dryRun ? 'Dry run: nothing was posted' : 'Correction applied'} withCloseButton onClose={() => setResult(null)}>
          {result.dryRun ? (
            <Text size="sm">The market is not live, so the batch stays planned.</Text>
          ) : (
            <Stack gap={2}>
              <Text size="sm">Batch <code>{result.id}</code> posted {(result.postedRefs || []).length} transaction(s).</Text>
              {(result.postedRefs || []).map((ref) => <Text key={ref} size="xs"><code>{ref}</code></Text>)}
            </Stack>
          )}
        </Alert>
      )}

      <Title order={3}>Batches</Title>
      <BatchList names={names} refreshKey={refreshKey} logger={logger} />
    </Stack>
  );
}

