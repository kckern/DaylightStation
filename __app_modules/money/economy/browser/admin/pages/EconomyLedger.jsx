/**
 * Economy Admin: the journal. Filter by person, type, time and ref; newest
 * first, 50 a page. A row opens the transaction (lines, reading, links, who
 * authorized it, note) with Reverse…: a correction batch that previews the
 * exact negation and applies it. The server's refusal (a stateful
 * transaction, one posted by a batch) is shown as it comes.
 */
import { useEffect, useState } from 'react';
import { Alert, Anchor, Button, Code, Drawer, Group, Select, Stack, Table, Text, TextInput, Textarea, Title } from '@mantine/core';
import { LoadingState, ErrorState, EmptyState } from '@/lib/ui/states.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import { Amount, ApplyCorrection, formatWhen, rosterKids, useLoad, usePageLogger } from '../components.jsx';

const PAGE = 50;
const EMPTY = { person: '', type: '', from: '', to: '', ref: '' };

/** acct:<person>:wallet:<currency> and friends: the currency is the last segment. */
const currencyOf = (account) => String(account).split(':').pop();

/** A filter date as an ISO instant: the start (or end) of that day in this browser's timezone. */
export const dayBound = (day, end = false) => (day ? new Date(`${day}T${end ? '23:59:59.999' : '00:00:00'}`).toISOString() : null);

function toQuery(f, cursor) {
  return {
    person: (f.person || '').trim() || null,
    type: f.type.trim() || null,
    ref: f.ref.trim() || null,
    from: dayBound(f.from),
    to: dayBound(f.to, true),
    cursor: cursor || null,
    limit: PAGE,
  };
}

function Lines({ lines }) {
  return (
    <Stack gap={2}>
      {(lines || []).map((l, i) => (
        <Group key={`${l.account}-${i}`} gap="xs" wrap="nowrap">
          <Amount currency={currencyOf(l.account)} n={l.delta} signed size={14} />
          <Text size="xs" c="dimmed"><code>{l.account}</code>{l.tranche ? ` · ${l.tranche}` : ''}</Text>
        </Group>
      ))}
    </Stack>
  );
}

function Json({ label, value }) {
  if (value == null || (typeof value === 'object' && !Object.keys(value).length)) return null;
  return (
    <Stack gap={2}>
      <Text size="sm" fw={500}>{label}</Text>
      <Code block>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</Code>
    </Stack>
  );
}

function TransactionDrawer({ txn, names, onClose, onReversed, logger }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [reversing, setReversing] = useState(false);

  useEffect(() => { setReason(''); setBatch(null); setRefusal(null); setReversing(false); }, [txn?.id]);

  const plan = async () => {
    setBusy(true); setRefusal(null);
    logger.info('economy.admin.ledger.reverse.plan', { txnId: txn.id });
    const r = await economyAdminApi.corrections.plan({ kind: 'reverse', txnId: txn.id, reason: reason.trim() });
    setBusy(false);
    if (r.ok) { setBatch(r.value); return; }
    logger.warn('economy.admin.ledger.reverse.refused', { txnId: txn.id, code: r.code });
    setRefusal(r);
  };

  return (
    <Drawer opened={!!txn} onClose={onClose} position="right" size="lg" title={txn ? `${txn.type} · ${txn.id}` : ''}>
      {txn && (
        <Stack gap="md">
          <Text size="sm">{formatWhen(txn.at)} · ref <code>{txn.ref}</code></Text>
          <Stack gap={2}><Text size="sm" fw={500}>Lines</Text><Lines lines={txn.lines} /></Stack>
          <Json label="Reading" value={txn.reading} />
          <Json label="Links" value={txn.links} />
          <Json label="Authorized by" value={txn.authorized_by} />
          <Json label="Note" value={txn.note} />
          {batch ? (
            <ApplyCorrection batch={batch} names={names} logger={logger} onCancel={() => setBatch(null)} onApplied={(v) => onReversed(v)} />
          ) : reversing ? (
            <Stack gap="sm">
              <Textarea label="Why reverse it" value={reason} onChange={(e) => setReason(e.currentTarget.value)} autosize minRows={2} />
              {refusal && <Alert color="red" title="Cannot reverse">{refusal.message}</Alert>}
              <Group>
                <Button onClick={plan} loading={busy} disabled={!reason.trim()}>Preview reversal</Button>
                <Button variant="default" onClick={() => setReversing(false)}>Cancel</Button>
              </Group>
            </Stack>
          ) : (
            <Group><Button color="red" variant="light" onClick={() => setReversing(true)}>Reverse…</Button></Group>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

export default function EconomyLedger() {
  const logger = usePageLogger('ledger');
  const [draft, setDraft] = useState(EMPTY);
  const [filters, setFilters] = useState(EMPTY);
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(null);
  const { loading, value, error, reload } = useLoad(() => economyAdminApi.ledger(toQuery(filters, cursor)), [filters, cursor]);
  // The roster names the person filter and the reversal preview; the ledger works without it.
  const { value: overview } = useLoad(() => economyAdminApi.overview());
  const kids = rosterKids(overview);
  const names = Object.fromEntries(kids.map((k) => [k.person, k.name]));
  const personOptions = kids.map((k) => ({ value: k.person, label: k.name || k.person }));

  useEffect(() => { logger.info('economy.admin.ledger.mounted', {}); }, [logger]);

  const set = (k) => (e) => { const v = e.currentTarget.value; setDraft((d) => ({ ...d, [k]: v })); };
  const search = (e) => {
    e?.preventDefault?.();
    logger.info('economy.admin.ledger.search', { ...draft });
    setCursor(0); setFilters(draft);
  };
  const openRow = (t) => { logger.debug('economy.admin.ledger.open', { txnId: t.id }); setOpen(t); };

  return (
    <Stack gap="md" className="economy-admin economy-admin-ledger">
      <Title order={2}>Ledger</Title>
      <form onSubmit={search}>
        <Group align="flex-end" gap="sm" wrap="wrap">
          <Select label="Person" data={personOptions} value={draft.person || null} clearable searchable placeholder="Anyone"
            onChange={(v) => setDraft((d) => ({ ...d, person: v || '' }))} />
          <TextInput label="Type" value={draft.type} onChange={set('type')} placeholder="payout, purchase…" />
          <TextInput label="From" type="date" value={draft.from} onChange={set('from')} />
          <TextInput label="To" type="date" value={draft.to} onChange={set('to')} />
          <TextInput label="Ref" value={draft.ref} onChange={set('ref')} placeholder="contains" />
          <Button type="submit">Search</Button>
          <Button variant="subtle" onClick={() => { setDraft(EMPTY); setCursor(0); setFilters(EMPTY); }}>Clear</Button>
        </Group>
      </form>

      {loading && !value ? <LoadingState label="the ledger" /> : error ? (
        <ErrorState label="The ledger" error={error} onRetry={reload} />
      ) : value.items.length === 0 ? <EmptyState title="No transactions match" /> : (
        <>
          <Text size="sm" c="dimmed">{value.total} transactions · showing {cursor + 1}–{cursor + value.items.length}</Text>
          <Table highlightOnHover aria-label="Transactions">
            <Table.Thead><Table.Tr><Table.Th>Time</Table.Th><Table.Th>Type</Table.Th><Table.Th>Ref</Table.Th><Table.Th>Amounts</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {value.items.map((t) => (
                <Table.Tr key={t.id} onClick={() => openRow(t)} style={{ cursor: 'pointer' }} data-txn={t.id}>
                  <Table.Td>
                    <Anchor component="button" type="button" size="sm" aria-label={`Open ${t.type} ${t.ref}`}
                      onClick={(e) => { e.stopPropagation(); openRow(t); }}>{formatWhen(t.at)}</Anchor>
                  </Table.Td>
                  <Table.Td>{t.type}</Table.Td>
                  <Table.Td><Text size="xs"><code>{t.ref}</code></Text></Table.Td>
                  <Table.Td><Lines lines={t.lines} /></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Group>
            <Button variant="default" disabled={cursor === 0} onClick={() => setCursor(Math.max(0, cursor - PAGE))}>Newer</Button>
            <Button variant="default" disabled={value.nextCursor == null} onClick={() => setCursor(value.nextCursor)}>Older</Button>
          </Group>
        </>
      )}

      <TransactionDrawer txn={open} names={names} logger={logger} onClose={() => setOpen(null)}
        onReversed={() => { setOpen(null); reload(); }} />
    </Stack>
  );
}

