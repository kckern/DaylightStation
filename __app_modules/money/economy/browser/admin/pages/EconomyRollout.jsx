/**
 * Economy Admin: rollout. The seven steps of the market rollout in order,
 * each done or not with what to do (the server's words), the pending-restart
 * banner, and the one step the Admin runs itself: the legacy-ledger
 * migration (plan per child, then apply, confirmed). Every other step is a
 * deliberate config edit; there are no buttons for them.
 */
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Group, List, Modal, Stack, Table, Text, Title } from '@mantine/core';
import { LoadingState, ErrorState } from '@/lib/ui/states.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import { Amount, PersonBadge, formatWhen, notifyFail, notifyOk, rosterKids, useLoad, usePageLogger } from '../components.jsx';

export const STEP_LABELS = {
  plan_clean: 'Migration plan is clean',
  migrated: 'Per-user ledgers migrated',
  ledger_journal: 'Ledger on the journal',
  market_live: 'Market live',
  paid_play: 'Paid play in the browser arcade',
  bank_tile: 'Bank tile in Fitness',
  tv_enforcement: 'TV enforcement',
};

function Balances({ values, diffs }) {
  const entries = Object.entries(values || {});
  if (!entries.length) return <Text size="sm" c="dimmed">—</Text>;
  return (
    <Stack gap={2}>
      {entries.map(([c, n]) => (
        <span key={c} data-differs={diffs.has(c) ? 'true' : undefined} style={diffs.has(c) ? { color: 'var(--mantine-color-red-text)', fontWeight: 600 } : undefined}>
          <Amount currency={c} n={n} />
        </span>
      ))}
    </Stack>
  );
}

function MigrationPlan({ plan, names }) {
  const users = plan?.users || [];
  if (!users.length) return <Text size="sm" c="dimmed">No child has a per-user ledger to move.</Text>;
  return (
    <Table withTableBorder aria-label="Migration plan">
      <Table.Thead>
        <Table.Tr><Table.Th>Child</Table.Th><Table.Th>Entries</Table.Th><Table.Th>Transactions</Table.Th><Table.Th>Already migrated</Table.Th><Table.Th>Per-user ledger</Table.Th><Table.Th>Journal</Table.Th><Table.Th>Differences</Table.Th></Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {users.map((u) => {
          const diffs = new Set((u.differences || []).map((d) => d.currency));
          return (
            <Table.Tr key={u.userId} data-user={u.userId} style={diffs.size ? { background: 'var(--mantine-color-red-light)' } : undefined}>
              <Table.Td><PersonBadge id={u.userId} name={names[u.userId]} size={22} /></Table.Td>
              <Table.Td>{u.entries}</Table.Td>
              <Table.Td>{u.transactions}</Table.Td>
              <Table.Td>{u.alreadyMigrated} of {u.transactions}</Table.Td>
              <Table.Td><Balances values={u.legacy} diffs={diffs} /></Table.Td>
              <Table.Td><Balances values={u.journal} diffs={diffs} /></Table.Td>
              <Table.Td>
                {diffs.size === 0 ? <Badge color="green" variant="light">none</Badge> : (
                  <Stack gap={2}>
                    {u.differences.map((d) => (
                      <Text key={d.currency} size="sm" c="red">
                        {d.currency}: {d.legacy ?? '—'} vs {d.journal ?? '—'}{d.reason ? ` (${d.reason})` : ''}
                      </Text>
                    ))}
                  </Stack>
                )}
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function Migration({ names, onApplied, logger }) {
  const [state, setState] = useState({ loading: false, value: null, error: null });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);

  const loadPlan = async () => {
    logger.info('economy.admin.rollout.migration.plan', {});
    setState((s) => ({ ...s, loading: true, error: null }));
    const r = await economyAdminApi.migration.get();
    if (!r.ok) logger.warn('economy.admin.rollout.migration.refused', { code: r.code });
    setState(r.ok ? { loading: false, value: r.value, error: null } : { loading: false, value: null, error: r });
  };

  const apply = async () => {
    setBusy(true);
    logger.info('economy.admin.rollout.migration.apply', {});
    const r = await economyAdminApi.migration.apply();
    setBusy(false);
    if (!r.ok) { logger.warn('economy.admin.rollout.migration.apply-refused', { code: r.code }); notifyFail('Migration not applied', r); return; }
    setConfirming(false);
    setReport(Array.isArray(r.value) ? r.value : []);
    logger.info('economy.admin.rollout.migration.applied', { users: Array.isArray(r.value) ? r.value.length : 0 });
    notifyOk('Migration applied');
    await loadPlan();
    onApplied?.();
  };

  const unavailable = state.error?.code === 'NO_MIGRATION';
  const differing = (state.value?.plan?.users || []).filter((u) => (u.differences || []).length > 0);
  return (
    <Stack gap="sm">
      <Title order={3}>Migration</Title>
      <Group>
        <Button variant="default" onClick={loadPlan} loading={state.loading}>Migration plan</Button>
        <Button color="orange" onClick={() => setConfirming(true)} disabled={unavailable || !state.value}
          title={state.value ? undefined : 'Load the migration plan first'}>Apply migration</Button>
      </Group>
      {unavailable ? (
        <Alert color="gray" title="Migration not available on this server">{state.error.message}</Alert>
      ) : state.error ? (
        <Alert color="red" title="Migration plan failed">{state.error.message}</Alert>
      ) : null}
      {state.value && (
        <Stack gap="xs">
          {state.value.status?.appliedAt && <Text size="sm" c="dimmed">Last applied {formatWhen(state.value.status.appliedAt)}</Text>}
          <MigrationPlan plan={state.value.plan} names={names} />
        </Stack>
      )}
      {report && (
        <Alert color="green" title="Migration applied" withCloseButton onClose={() => setReport(null)}>
          {report.length === 0 ? <Text size="sm">Nothing to move.</Text> : (
            <List size="sm">{report.map((u) => <List.Item key={u.userId}>{names[u.userId] || u.userId}: {u.posted} posted, {u.markers} markers</List.Item>)}</List>
          )}
        </Alert>
      )}
      <Modal opened={confirming} onClose={() => setConfirming(false)} title="Apply the migration?">
        <Stack gap="sm">
          <Text size="sm">Moves the per-user ledgers into the household journal. It is idempotent: anything already moved is skipped. It does NOT switch the ledger.</Text>
          {differing.length > 0 && (
            <Alert color="red" title="These children's totals differ">
              <List size="sm" aria-label="Children with differences">
                {differing.map((u) => (
                  <List.Item key={u.userId}>
                    {names[u.userId] || u.userId}: {u.differences.map((d) => `${d.currency} ${d.legacy ?? '—'} vs ${d.journal ?? '—'}${d.reason ? ` (${d.reason})` : ''}`).join('; ')}
                  </List.Item>
                ))}
              </List>
            </Alert>
          )}
          <Group>
            <Button color="orange" loading={busy} onClick={apply}>Apply migration</Button>
            <Button variant="default" onClick={() => setConfirming(false)}>Cancel</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

export default function EconomyRollout() {
  const logger = usePageLogger('rollout');
  const { loading, value, error, reload } = useLoad(() => economyAdminApi.rollout());
  const { value: overview } = useLoad(() => economyAdminApi.overview());
  const names = Object.fromEntries(rosterKids(overview).map((k) => [k.person, k.name]));

  useEffect(() => { logger.info('economy.admin.rollout.mounted', {}); }, [logger]);

  return (
    <Stack gap="md" className="economy-admin economy-admin-rollout">
      <Group justify="space-between">
        <Title order={2}>Rollout</Title>
        <Button variant="default" size="xs" onClick={reload} loading={loading}>Refresh</Button>
      </Group>
      {loading && !value ? <LoadingState label="the rollout" /> : error ? (
        <ErrorState label="The rollout" error={error} onRetry={reload} />
      ) : (
        <>
          {value.pendingRestart && (
            <Alert color="orange" title="A ledger change waits for a restart">
              The config names a different ledger store than the one running. The ledger store is chosen at boot, so it takes effect at the next backend restart.
            </Alert>
          )}
          <Table aria-label="Rollout steps">
            <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>Step</Table.Th><Table.Th>State</Table.Th><Table.Th>How</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {(value.steps || []).map((s, i) => (
                <Table.Tr key={s.id} data-step={s.id}>
                  <Table.Td>{i + 1}</Table.Td>
                  <Table.Td><Text size="sm" fw={500}>{STEP_LABELS[s.id] || s.id}</Text></Table.Td>
                  <Table.Td><Badge color={s.done ? 'green' : 'gray'} variant={s.done ? 'filled' : 'light'}>{s.done ? 'done' : 'not done'}</Badge></Table.Td>
                  <Table.Td><Text size="sm">{s.how}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </>
      )}
      <Text size="sm" c="dimmed">
        Switching the ledger, turning the market live, paid play, the Bank tile and TV enforcement are deliberate config edits (see the runbook).
      </Text>
      <Migration names={names} logger={logger} onApplied={reload} />
    </Stack>
  );
}
