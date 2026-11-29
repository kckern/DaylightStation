/**
 * Economy Admin: the kids. Without an id, every child on the roster (a child
 * with no coins yet reads zero) and the exact figures; with one (/admin/economy/kids/:id), that child's bank as a
 * grown-up reads it: balances per coin and tranche, game time, savings,
 * investments, certificates and history. Two actions: Adjust… (a correction
 * batch: plan, preview, apply) and Free time… (game minutes on the house).
 */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Anchor, Badge, Button, Group, Modal, NumberInput, Select, Stack, Table, Text, TextInput, Textarea, Title } from '@mantine/core';
import { LoadingState, ErrorState, EmptyState } from '@/lib/ui/states.jsx';
import { SectionCard } from '@/lib/ui/cards.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import {
  Amount, Amounts, ApplyCorrection, LedgerNotSwitchedBanner, PersonBadge, journalNotLive, rosterKids, formatUsd, formatWhen, notifyFail, notifyOk, useLoad, usePageLogger,
} from '../components.jsx';

/** The journal's tranches (domain/market/journal.mjs TRANCHES). */
export const TRANCHES = ['earned', 'gift', 'purchased', 'returns', 'migrated'];

function KidsList({ logger }) {
  const { loading, value: o, error, reload } = useLoad(() => economyAdminApi.overview());
  useEffect(() => { logger.info('economy.admin.kids.mounted', {}); }, [logger]);
  if (loading && !o) return <LoadingState label="kids" />;
  if (error) return <ErrorState label="The kids list" error={error} onRetry={reload} />;
  const kids = rosterKids(o);
  const currencies = [...new Set(kids.flatMap((k) => Object.keys(k.exact || {})))];
  return (
    <Stack gap="md" className="economy-admin economy-admin-kids">
      <Title order={2}>Kids</Title>
      <LedgerNotSwitchedBanner ledgerStore={o.ledgerStore} />
      {kids.length === 0 ? <EmptyState title="No children on the roster" /> : (
        <Table highlightOnHover aria-label="Kids">
          <Table.Thead><Table.Tr><Table.Th>Who</Table.Th>{currencies.map((c) => <Table.Th key={c}>{c}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {kids.map((k) => (
              <Table.Tr key={k.person}>
                <Table.Td><Anchor component={Link} to={`/admin/economy/kids/${encodeURIComponent(k.person)}`}><PersonBadge id={k.person} name={k.name} /></Anchor></Table.Td>
                {currencies.map((c) => <Table.Td key={c}><Amount currency={c} n={k.exact?.[c] ?? 0} /></Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}

function AdjustModal({ kid, opened, onClose, onDone, logger }) {
  const currencies = Object.keys(kid.currencies || kid.exact || {});
  const [currency, setCurrency] = useState(currencies[0] || 'silver');
  const [delta, setDelta] = useState('');
  const [tranche, setTranche] = useState('earned');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(null);

  const reset = () => { setBatch(null); setDelta(''); setReason(''); setTranche('earned'); };
  const close = () => { reset(); onClose(); };

  const plan = async () => {
    setBusy(true);
    const body = { kind: 'adjust', person: kid.person, currency, delta: Number(delta), tranche, reason: reason.trim() };
    logger.info('economy.admin.kid.adjust.plan', { person: kid.person, currency, delta: body.delta, tranche });
    const r = await economyAdminApi.corrections.plan(body);
    setBusy(false);
    if (r.ok) setBatch(r.value);
    else notifyFail('Could not plan the adjustment', r);
  };

  const canPlan = Number(delta) !== 0 && Number.isFinite(Number(delta)) && reason.trim() !== '';

  return (
    <Modal opened={opened} onClose={close} title={`Adjust ${kid.name || kid.person}`} size="lg">
      {batch ? (
        <ApplyCorrection batch={batch} names={{ [kid.person]: kid.name }} logger={logger}
          onCancel={() => setBatch(null)} onApplied={(v) => { close(); onDone(v); }} />
      ) : (
        <Stack gap="sm">
          <Select label="Coin" data={currencies} value={currency} onChange={(v) => setCurrency(v || currencies[0])} allowDeselect={false} />
          <NumberInput label="Amount (− to take away)" value={delta} onChange={setDelta} decimalScale={6} />
          <Select label="Tranche" data={TRANCHES} value={tranche} onChange={(v) => setTranche(v || 'earned')} allowDeselect={false} />
          <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} autosize minRows={2} />
          <Group><Button onClick={plan} loading={busy} disabled={!canPlan}>Preview</Button></Group>
        </Stack>
      )}
    </Modal>
  );
}

/** The product free time is given in: the child's metered product (game time). */
export const meteredProductOf = (kid) => Object.entries(kid?.products || {}).find(([, p]) => p?.kind === 'metered')?.[0] || null;

function FreeTimeModal({ kid, product, opened, onClose, onDone, logger }) {
  const [minutes, setMinutes] = useState(15);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    logger.info('economy.admin.kid.free-time', { person: kid.person, product, minutes: Number(minutes) });
    const r = await economyAdminApi.waiting.freeGrant({ person: kid.person, product, units: Number(minutes), note: reason.trim() || null });
    setBusy(false);
    if (!r.ok) { notifyFail('Free time not given', r); return; }
    notifyOk('Free time given', `${minutes} minutes for ${kid.name || kid.person}.`);
    setReason('');
    onClose();
    onDone(r.value);
  };
  return (
    <Modal opened={opened} onClose={onClose} title={`Free time for ${kid.name || kid.person}`}>
      <Stack gap="sm">
        <NumberInput label="Minutes" min={1} value={minutes} onChange={setMinutes} allowDecimal={false} />
        <TextInput label="Reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
        <Group><Button onClick={submit} loading={busy} disabled={!(Number(minutes) > 0)}>Give time</Button></Group>
      </Stack>
    </Modal>
  );
}

function KidDetail({ id, logger }) {
  const { loading, value: kid, error, reload } = useLoad(() => economyAdminApi.kid(id), [id]);
  const [modal, setModal] = useState(null);
  useEffect(() => { logger.info('economy.admin.kid.mounted', { person: id }); }, [logger, id]);

  if (loading && !kid) return <LoadingState label="this child's bank" />;
  if (error) return <ErrorState label="This child's bank" error={error} onRetry={reload} />;

  const currencies = Object.keys(kid.exact || {});
  const products = Object.entries(kid.products || {});
  const certificates = (kid.instruments || []).filter((i) => i.kind === 'certificate');
  const done = () => { setModal(null); reload(); };
  const timeProduct = meteredProductOf(kid);
  const freeTimeBlocked = kid.mode === 'off' ? 'The market is off, so no time can be given.'
    : !timeProduct ? 'No metered product (game time) is set up.' : null;

  return (
    <Stack gap="md" className="economy-admin economy-admin-kid">
      <Anchor component={Link} to="/admin/economy/kids" size="sm">← Kids</Anchor>
      <LedgerNotSwitchedBanner ledgerStore={kid.ledgerStore} />
      <Group justify="space-between">
        <Group gap="sm"><PersonBadge id={kid.person} name={kid.name} size={40} /><Badge variant="light">{kid.mode}</Badge></Group>
        <Group>
          <Button onClick={() => setModal('adjust')} disabled={journalNotLive(kid.ledgerStore)}
            title={journalNotLive(kid.ledgerStore) ? 'Adjustments wait for the ledger switch' : undefined}>Adjust…</Button>
          <Button variant="default" onClick={() => setModal('time')} disabled={!!freeTimeBlocked} title={freeTimeBlocked || undefined}>Free time…</Button>
        </Group>
      </Group>
      {freeTimeBlocked && <Text size="xs" c="dimmed">Free time: {freeTimeBlocked}</Text>}

      <SectionCard title="Balances">
        <Table aria-label="Balances">
          <Table.Thead><Table.Tr><Table.Th>Coin</Table.Th><Table.Th>Balance</Table.Th>{TRANCHES.map((t) => <Table.Th key={t}>{t}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {currencies.map((c) => (
              <Table.Tr key={c}>
                <Table.Td>{kid.currencies?.[c]?.name || c}</Table.Td>
                <Table.Td><Amount currency={c} n={kid.exact[c]} /></Table.Td>
                {TRANCHES.map((t) => <Table.Td key={t}>{kid.tranches?.[c]?.[t] ? <Amount currency={c} n={kid.tranches[c][t]} /> : '—'}</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </SectionCard>

      <SectionCard title="Game time">
        {products.length === 0 ? <Text size="sm">No time products.</Text> : (
          <Stack gap={4}>
            {products.map(([pid, p]) => (
              <Text key={pid} size="sm">{p.label}: {p.available}{p.kind === 'metered' ? ' min' : ' left'}</Text>
            ))}
          </Stack>
        )}
      </SectionCard>

      <SectionCard title="Savings">
        {(kid.deposits || []).length === 0 ? <Text size="sm">No open deposits.</Text> : (
          <Table aria-label="Deposits">
            <Table.Thead><Table.Tr><Table.Th>Deposit</Table.Th><Table.Th>Balance</Table.Th><Table.Th>Principal</Table.Th><Table.Th>Matures</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {kid.deposits.map((d) => (
                <Table.Tr key={d.id}>
                  <Table.Td>{d.offer || d.id}</Table.Td>
                  <Table.Td><Amount currency={d.currency} n={d.balance} /></Table.Td>
                  <Table.Td><Amount currency={d.currency} n={d.principal} /></Table.Td>
                  <Table.Td>{formatWhen(d.maturesAt)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </SectionCard>

      <SectionCard title="Investments">
        {(kid.positions || []).length === 0 ? <Text size="sm">No positions.</Text> : (
          <Table aria-label="Positions">
            <Table.Thead><Table.Tr><Table.Th>Asset</Table.Th><Table.Th>Units</Table.Th><Table.Th>Cost</Table.Th><Table.Th>Value</Table.Th><Table.Th>Gain</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {kid.positions.map((p) => (
                <Table.Tr key={p.id}>
                  <Table.Td>{p.name || p.asset}{p.stale ? <Badge ml="xs" size="xs" color="yellow">stale price</Badge> : null}</Table.Td>
                  <Table.Td>{p.units}</Table.Td>
                  <Table.Td><Amount currency={p.currency} n={p.costBasis} /></Table.Td>
                  <Table.Td>{p.value == null ? '—' : <Amount currency={p.currency} n={p.value} />}</Table.Td>
                  <Table.Td>{p.gain == null ? '—' : <Amount currency={p.currency} n={p.gain} signed />}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </SectionCard>

      <SectionCard title="Certificates">
        {certificates.length === 0 ? <Text size="sm">No unpaid certificates.</Text> : (
          <Stack gap={4}>
            {certificates.map((c) => (
              <Text key={c.id} size="sm">{formatUsd(c.amount?.usd)} · <Amount currency={c.amount?.currency || 'gold'} n={c.amount?.coins} /> · {c.state} · expires {formatWhen(c.expiresAt)}</Text>
            ))}
          </Stack>
        )}
      </SectionCard>

      <SectionCard title="History">
        {(kid.history || []).length === 0 ? <Text size="sm">Nothing yet.</Text> : (
          <Stack gap={2} aria-label="History">
            {kid.history.map((h) => (
              // Exact figures from `amounts`; the server's `text` is the Bank's rounded child wording.
              <Group key={h.id} gap="xs" wrap="nowrap">
                <Text span c="dimmed" size="xs">{formatWhen(h.at)}</Text>
                {h.amounts && Object.keys(h.amounts).length
                  ? <><Amounts values={h.amounts} signed /><Text span size="sm">· {String(h.text || '').split(' · ').slice(1).join(' · ') || h.type}</Text></>
                  : <Text span size="sm">{h.text}</Text>}
              </Group>
            ))}
          </Stack>
        )}
      </SectionCard>

      <SectionCard title="This week">
        {(() => {
          const rows = Object.entries(kid.statement?.rows || {}).filter(([, v]) => v && Object.keys(v).length);
          if (rows.length) {
            return (
              <Stack gap={4} aria-label="This week">
                {rows.map(([k, v]) => (
                  <Group key={k} gap="sm" wrap="nowrap"><Text size="sm" w={90}>{k[0].toUpperCase() + k.slice(1)}</Text><Amounts values={v} /></Group>
                ))}
              </Stack>
            );
          }
          return (kid.statement?.lines || []).length === 0 ? <Text size="sm">Nothing this week.</Text>
            : <Stack gap={2}>{kid.statement.lines.map((l) => <Text key={l} size="sm">{l}</Text>)}</Stack>;
        })()}
      </SectionCard>

      <AdjustModal kid={kid} opened={modal === 'adjust'} onClose={() => setModal(null)} onDone={done} logger={logger} />
      <FreeTimeModal kid={kid} product={timeProduct} opened={modal === 'time'} onClose={() => setModal(null)} onDone={done} logger={logger} />
    </Stack>
  );
}

export default function EconomyKids() {
  const { id } = useParams();
  const logger = usePageLogger('kids');
  return id ? <KidDetail id={id} logger={logger} /> : <KidsList logger={logger} />;
}

