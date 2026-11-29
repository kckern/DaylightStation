/**
 * Economy Admin overview: is the market on and healthy? Mode, whether the
 * config validates (and which defaults filled gaps), integrity problems from
 * the journal check, the reserve, promised interest, open games and which
 * ledger store the backend booted with.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Anchor, Badge, Button, Collapse, Group, List, Stack, Table, Text, Title } from '@mantine/core';
import { LoadingState, ErrorState } from '@/lib/ui/states.jsx';
import { SectionCard } from '@/lib/ui/cards.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import { Amounts, LedgerNotSwitchedBanner, PersonBadge, formatUsd, formatWhen, notifyFail, rosterKids, useLoad, usePageLogger } from '../components.jsx';

const MODE_COLOR = { live: 'green', 'dry-run': 'yellow', off: 'gray' };

function minutes(ms) {
  return ms == null ? 'unlimited' : `${Math.max(0, Math.round(ms / 60000))} min left`;
}

export default function EconomyOverview() {
  const logger = usePageLogger('overview');
  const { loading, value: o, error, reload } = useLoad(() => economyAdminApi.overview());
  const [showDefaults, setShowDefaults] = useState(false);
  // A fresh "Check now" result, shown until the next Refresh.
  const [fresh, setFresh] = useState(null);
  const [checking, setChecking] = useState(false);
  const refresh = () => { setFresh(null); reload(); };
  const checkNow = async () => {
    setChecking(true);
    logger.info('economy.admin.overview.integrity.check', {});
    const r = await economyAdminApi.checkIntegrity();
    setChecking(false);
    if (!r.ok) { notifyFail('Integrity check failed', r); return; }
    logger.info('economy.admin.overview.integrity.checked', { problems: r.value?.problems?.length ?? 0 });
    setFresh(r.value);
  };

  useEffect(() => { logger.info('economy.admin.overview.mounted', {}); }, [logger]);
  useEffect(() => {
    if (o) logger.debug('economy.admin.overview.loaded', { mode: o.mode, valid: o.valid, problems: o.integrity?.length ?? 0 });
  }, [o, logger]);

  if (loading && !o) return <LoadingState label="economy overview" />;
  if (error) return <ErrorState label="The economy overview" error={error} onRetry={reload} />;

  const names = Object.fromEntries(rosterKids(o).map((k) => [k.person, k.name]));
  const problems = (fresh ? fresh.problems : o.integrity) || [];
  const checkedAt = fresh ? fresh.checkedAt : o.integrityCheckedAt;
  const defaults = o.defaultsUsed || [];
  const errors = o.errors || [];

  return (
    <Stack gap="md" className="economy-admin economy-admin-overview">
      <Group justify="space-between">
        <Title order={2}>Economy</Title>
        <Button variant="default" size="xs" onClick={refresh} loading={loading}>Refresh</Button>
      </Group>

      <Group gap="sm">
        <Badge size="lg" color={MODE_COLOR[o.mode] || 'gray'} aria-label="Market mode">{o.mode}</Badge>
        <Badge size="lg" variant="light" color={o.valid ? 'green' : 'red'}>{o.valid ? 'Config valid' : 'Config invalid'}</Badge>
        <Badge size="lg" variant="outline">Ledger: {o.ledgerStore}</Badge>
        {o.pendingRestart && <Badge size="lg" color="orange" title="The config names another ledger store; it takes effect at the next backend restart.">Ledger change waits for a restart</Badge>}
        {o.switches?.spending_paused && <Badge size="lg" color="orange">Spending paused</Badge>}
      </Group>

      <LedgerNotSwitchedBanner ledgerStore={o.ledgerStore} />

      {o.mode !== 'live' && (
        <Alert color="blue" title="The market is not live">
          See <Anchor component={Link} to="/admin/economy/rollout">Rollout</Anchor> for the steps that remain.
        </Alert>
      )}

      {errors.length > 0 && (
        <Alert color="red" title="Config errors">
          <List size="sm">{errors.map((e, i) => <List.Item key={`${e.path}-${i}`}><code>{e.path}</code>: {e.message}</List.Item>)}</List>
        </Alert>
      )}

      <SectionCard title="Defaults used" actions={defaults.length > 0 && (
        <Button size="xs" variant="subtle" onClick={() => setShowDefaults((v) => !v)}>{showDefaults ? 'Hide' : 'Show'}</Button>
      )}>
        <Text size="sm">{defaults.length === 0 ? 'None: every setting comes from the config.' : `${defaults.length} settings fall back to a default.`}</Text>
        <Collapse in={showDefaults}>
          <List size="sm" mt="xs" aria-label="Defaults used">{defaults.map((d) => <List.Item key={d}><code>{d}</code></List.Item>)}</List>
        </Collapse>
      </SectionCard>

      <SectionCard title="Integrity" actions={<Button size="xs" variant="subtle" onClick={checkNow} loading={checking}>Check now</Button>}>
        <Text size="xs" c="dimmed">{checkedAt ? `Checked ${formatWhen(checkedAt)}` : 'Not checked yet'}</Text>
        {problems.length === 0 ? <Text size="sm">No problems</Text> : (
          <Table withTableBorder aria-label="Integrity problems">
            <Table.Thead><Table.Tr><Table.Th>Problem</Table.Th><Table.Th>Account</Table.Th><Table.Th>Balance</Table.Th><Table.Th>Expected</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {problems.map((p, i) => (
                <Table.Tr key={`${p.code}-${p.account || p.txn || p.ref || i}`}>
                  <Table.Td><Badge color="red" variant="light">{p.code}</Badge>{p.message ? <Text size="xs">{p.message}</Text> : null}</Table.Td>
                  <Table.Td><code>{p.account || p.txn || p.ref || '—'}</code>{p.currency || p.tranche ? <Text size="xs">{[p.currency, p.tranche].filter(Boolean).join(' · ')}</Text> : null}</Table.Td>
                  <Table.Td>{p.balance ?? '—'}</Table.Td>
                  <Table.Td>{p.expected ?? '—'}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </SectionCard>

      <Group grow align="flex-start">
        <SectionCard title="Reserve">
          <Text size="xl" fw={600}>{o.reserveUsd == null ? 'Not tracked' : formatUsd(o.reserveUsd)}</Text>
          <Text size="xs" c="dimmed">Cash the house holds for certificates and cash-ins.</Text>
        </SectionCard>
        <SectionCard title="Promised interest">
          <Amounts values={o.promisedInterest} />
        </SectionCard>
      </Group>

      <SectionCard title="Open games">
        {(o.openGrants || []).length === 0 ? <Text size="sm">No games running.</Text> : (
          <Table aria-label="Open games">
            <Table.Thead><Table.Tr><Table.Th>Device</Table.Th><Table.Th>Product</Table.Th><Table.Th>Players</Table.Th><Table.Th>Time</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {o.openGrants.map((g) => (
                <Table.Tr key={g.id}>
                  <Table.Td>{g.device || '—'}</Table.Td>
                  <Table.Td>{g.product}{g.unlimited ? ' (family time)' : ''}</Table.Td>
                  <Table.Td><Group gap="xs">{(g.participants || []).map((p) => <PersonBadge key={p.person} id={p.person} name={names[p.person]} size={20} />)}</Group></Table.Td>
                  <Table.Td>{minutes(g.remainingMs)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </SectionCard>

      <SectionCard title="Kids" actions={<Anchor component={Link} to="/admin/economy/kids" size="sm">All kids</Anchor>}>
        <Stack gap="xs">
          {(o.kids || []).map((k) => (
            <Group key={k.person} justify="space-between">
              <Anchor component={Link} to={`/admin/economy/kids/${encodeURIComponent(k.person)}`}><PersonBadge id={k.person} name={k.name} /></Anchor>
              <Amounts values={k.exact} />
            </Group>
          ))}
          {(o.approvals || []).length > 0 && (
            <Text size="sm">
              <Anchor component={Link} to="/admin/economy/waiting">{o.approvals.length} waiting on a grown-up</Anchor>
            </Text>
          )}
          {(o.openCertificates || []).length > 0 && (
            <Text size="sm" c="dimmed">{o.openCertificates.length} unpaid certificate(s), {formatUsd(o.openCertificates.reduce((s, c) => s + (Number(c.amount?.usd) || 0), 0))} in all.</Text>
          )}
        </Stack>
      </SectionCard>
    </Stack>
  );
}

