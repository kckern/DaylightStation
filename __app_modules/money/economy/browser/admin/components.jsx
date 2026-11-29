/**
 * Pieces every economy Admin page uses: exact amounts with their coin or gem,
 * a person's photo and name, a load hook, notifications, and the correction
 * review (plan → preview → apply, with the second confirm the server asks for
 * over the threshold). `explainRefusal(r)` adds a page's own words under a
 * refusal (the ledger switch behind PRECONDITION).
 *
 * Admins see exact figures: every currency to the micro-unit the ledger
 * holds (gold padded to two decimals). A child's screen floors to whole
 * coins; this one never does.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Anchor, Avatar, Button, Group, Stack, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import CoinIcon from '@/lib/icons/CoinIcon.jsx';
import GemIcon from '@/lib/icons/GemIcon.jsx';
import { DaylightMediaPath } from '@/lib/api.mjs';
import getLogger from '@/lib/logging/Logger.js';
import { economyAdminApi } from './economyAdminApi.js';

export function usePageLogger(page) {
  return useMemo(() => getLogger().child({ component: `economy-admin-${page}` }), [page]);
}

/**
 * Every child on the roster, each with their balances when they have any
 * (`overview.kids` holds only children with a balance). Children with a
 * balance but missing from the roster are kept at the end.
 */
export function rosterKids(o) {
  const withBalance = new Map((o?.kids || []).map((k) => [k.person, k]));
  const roster = (o?.roster || []).map((r) => ({ ...r, ...(withBalance.get(r.person) || {}), name: withBalance.get(r.person)?.name || r.name }));
  const inRoster = new Set(roster.map((r) => r.person));
  return [...roster, ...(o?.kids || []).filter((k) => !inRoster.has(k.person))];
}

/**
 * The exact figure as an admin reads it: every digit the ledger holds (to
 * the micro-unit), never cut. Gold is padded to at least two decimals.
 */
export function formatAmount(currency, n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  const exact = String(Math.round(v * 1e6) / 1e6);
  if (currency !== 'gold') return exact;
  const decimals = exact.includes('.') ? exact.split('.')[1].length : 0;
  return decimals >= 2 ? exact : v.toFixed(2);
}

export function formatUsd(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  return Number.isFinite(v) ? `$${v.toFixed(2)}` : '—';
}

export function formatWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

/** The coin or gem for a currency; any other currency draws as a gold coin. */
export function CurrencyIcon({ currency, size = 16 }) {
  if (currency === 'gems' || currency === 'gem') return <GemIcon size={size} label={currency} />;
  return <CoinIcon metal={currency === 'silver' ? 'silver' : 'gold'} size={size} label={currency} />;
}

/** "[coin] 12.35" with the full value in the title. Signed when `signed`. */
export function Amount({ currency, n, signed = false, size = 16 }) {
  const v = Number(n);
  const text = formatAmount(currency, v);
  const shown = signed && v > 0 ? `+${text}` : text.replace(/^-/, '−');
  return (
    <span className="economy-admin-amount" title={`${Number.isFinite(v) ? v : n} ${currency}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
      <CurrencyIcon currency={currency} size={size} />
      <span>{shown}</span>
    </span>
  );
}

/**
 * Said on every page whose figures come from the journal (Overview, Kids,
 * the earning what-if) while the backend still keeps children's coins in the
 * per-user ledgers: until the ledger switch the journal holds only what the
 * migration moved, so its balances and "paid" are not the children's real
 * coins. Nothing while the store is unknown or already 'journal'.
 */
export function journalNotLive(ledgerStore) {
  return typeof ledgerStore === 'string' && ledgerStore !== 'journal';
}

export function LedgerNotSwitchedBanner({ ledgerStore }) {
  if (!journalNotLive(ledgerStore)) return null;
  return (
    <Alert color="orange" title="Not the children's real coins yet" data-testid="ledger-not-switched">
      Children's coins are still in the per-user ledgers. These figures are the journal's until the ledger switch;
      see <Anchor component={Link} to="/admin/economy/rollout" c="var(--ds-text-high)" td="underline" fw={600}>Rollout</Anchor>.
    </Alert>
  );
}

/** Every currency of a { currency: amount } map, side by side. */
export function Amounts({ values, signed = false }) {
  const entries = Object.entries(values || {}).filter(([k]) => !k.startsWith('_'));
  if (!entries.length) return <Text size="sm" c="dimmed">—</Text>;
  return <Group gap="md" wrap="wrap">{entries.map(([c, n]) => <Amount key={c} currency={c} n={n} signed={signed} />)}</Group>;
}

/** A person's photo and name. Mantine draws the initials only when the photo will not load. */
export function PersonBadge({ id, name, size = 28 }) {
  const label = name || id || '';
  const initials = label.split(/[\s-]+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <Group gap={8} wrap="nowrap" data-person={id}>
      <Avatar size={size} radius="xl" src={id ? DaylightMediaPath(`/static/img/users/${id}`) : null} alt={label}>{initials}</Avatar>
      <Text size="sm">{label}</Text>
    </Group>
  );
}

export function notifyOk(title, message = null) {
  notifications.show({ color: 'green', title, message: message || undefined });
}

export function notifyFail(title, r) {
  notifications.show({ color: 'red', title, message: r?.message || 'Something went wrong.' });
}

/**
 * Run `load` (an economyAdminApi call) on mount and on reload().
 * Returns { loading, value, error, reload }.
 */
export function useLoad(load, deps = []) {
  const [state, setState] = useState({ loading: true, value: null, error: null });
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    const r = await run();
    if (n !== seq.current) return;
    setState(r.ok ? { loading: false, value: r.value, error: null } : { loading: false, value: null, error: r });
  }, [run]);
  useEffect(() => { reload(); return () => { seq.current++; }; }, [reload]);
  return { ...state, reload };
}

/** { person: { currency: total } } over a batch's lines. */
export function batchTotals(batch) {
  const out = {};
  for (const p of batch?.people || []) {
    for (const l of p.lines || []) {
      const by = (out[p.person] ??= {});
      by[l.currency] = Math.round(((by[l.currency] || 0) + Number(l.delta || 0)) * 1e6) / 1e6;
    }
  }
  return out;
}

/** { currency: total } over every person in a batch. */
export function batchGrandTotals(batch) {
  const out = {};
  for (const by of Object.values(batchTotals(batch))) {
    for (const [c, n] of Object.entries(by)) out[c] = Math.round(((out[c] || 0) + n) * 1e6) / 1e6;
  }
  return out;
}

/**
 * What a planned correction batch will post, person by person: every line
 * (with its study week when it has one), what a clawback could not cover
 * (written off, in silver, never posted) and each person's totals.
 */
export function BatchPreview({ batch, names = {} }) {
  const people = batch?.people || [];
  const rows = people.flatMap((p) => (p.lines || []).map((l, i) => ({ key: `${p.person}-${l.currency}-${l.week || ''}-${i}`, person: p.person, ...l })));
  const writtenOff = people.filter((p) => Number(p.writtenOff) > 0);
  const notCompared = batch?.notCompared || [];
  const notComparedNote = notCompared.length > 0 && (
    <Alert color="gray" title="Not compared" data-testid="not-compared">
      <Stack gap={4}>
        {notCompared.map((n) => (
          <Group key={`${n.person}-${n.week}`} gap="xs" wrap="nowrap" data-not-compared={n.person}>
            <PersonBadge id={n.person} name={names[n.person]} size={20} />
            <Text size="sm">{n.week}: {n.reason === 'held'
              ? `${n.held} earning line${n.held === 1 ? ' is' : 's are'} still open or unreadable, so nothing is taken back for this week`
              : 'the earnings preview does not know this child, so nothing is taken back for this week'}</Text>
          </Group>
        ))}
      </Stack>
    </Alert>
  );
  if (!rows.length && !writtenOff.length) {
    return <Stack gap="xs"><Text size="sm" c="dimmed">This correction posts nothing.</Text>{notComparedNote}</Stack>;
  }
  const withWeek = rows.some((r) => r.week);
  const totals = batchTotals(batch);
  return (
    <Stack gap="xs">
      <Table withTableBorder aria-label="Correction preview">
        <Table.Thead>
          <Table.Tr><Table.Th>Who</Table.Th>{withWeek && <Table.Th>Week</Table.Th>}<Table.Th>Amount</Table.Th><Table.Th>Tranche</Table.Th><Table.Th>Reason</Table.Th></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.key}>
              <Table.Td><PersonBadge id={r.person} name={names[r.person]} size={22} /></Table.Td>
              {withWeek && <Table.Td>{r.week || '—'}</Table.Td>}
              <Table.Td><Amount currency={r.currency} n={r.delta} signed /></Table.Td>
              <Table.Td>{r.tranche || 'earned'}</Table.Td>
              <Table.Td>{r.reason || batch.reason || '—'}</Table.Td>
            </Table.Tr>
          ))}
          {writtenOff.map((p) => (
            <Table.Tr key={`${p.person}-written-off`} data-written-off={p.person} style={{ background: 'var(--mantine-color-orange-light)' }}>
              <Table.Td><PersonBadge id={p.person} name={names[p.person]} size={22} /></Table.Td>
              {withWeek && <Table.Td>—</Table.Td>}
              <Table.Td><Amount currency="silver" n={p.writtenOff} /></Table.Td>
              <Table.Td colSpan={2}><Text size="sm" fw={500}>Written off: the wallet cannot cover it, so it is not taken back</Text></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {notComparedNote}
      {Object.keys(totals).length > 0 && (
        <Stack gap={4} aria-label="Correction totals">
          {Object.entries(totals).map(([person, by]) => (
            <Group key={person} gap="sm" wrap="nowrap">
              <Text size="sm" c="dimmed">Total</Text>
              <PersonBadge id={person} name={names[person]} size={20} />
              <Amounts values={by} signed />
            </Group>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * The second half of every correction: the preview of a planned batch and its
 * Apply button. A batch over the confirm threshold comes back NEEDS_CONFIRM;
 * the grown-up then confirms once more and it applies with confirm: true.
 */
export function ApplyCorrection({ batch, names, onApplied, onCancel, logger, explainRefusal = null }) {
  const [busy, setBusy] = useState(false);
  const [needsConfirm, setNeedsConfirm] = useState(null);
  const [refusal, setRefusal] = useState(null);

  const apply = async (confirm) => {
    setBusy(true); setRefusal(null);
    logger?.info('economy.admin.correction.apply', { id: batch.id, kind: batch.kind, confirm });
    const r = await economyAdminApi.corrections.apply(batch.id, confirm);
    setBusy(false);
    if (r.ok) {
      if (r.value?.dryRun) notifyOk('Dry run', 'The market is not live, so nothing was posted.');
      else notifyOk('Correction applied');
      logger?.info('economy.admin.correction.applied', { id: batch.id, dryRun: !!r.value?.dryRun });
      onApplied?.(r.value);
      return;
    }
    if (r.code === 'NEEDS_CONFIRM') { setNeedsConfirm(r.details?.over || []); return; }
    logger?.warn('economy.admin.correction.refused', { id: batch.id, code: r.code });
    setRefusal(r);
    notifyFail('Correction not applied', r);
  };

  return (
    <Stack gap="sm">
      <BatchPreview batch={batch} names={names} />
      {refusal && (
        <Alert color="red" title="Not applied">
          <Stack gap={4}><Text size="sm">{refusal.message}</Text>{explainRefusal?.(refusal)}</Stack>
        </Alert>
      )}
      {needsConfirm ? (
        <Alert color="yellow" title="This is a large correction">
          <Stack gap="xs">
            {needsConfirm.map((o) => (
              <Text key={`${o.person}-${o.currency}`} size="sm">
                {names?.[o.person] || o.person}: <Amount currency={o.currency} n={o.total} signed /> (over {formatAmount(o.currency, o.limit)})
              </Text>
            ))}
            <Group>
              <Button color="red" loading={busy} onClick={() => apply(true)}>Confirm and apply</Button>
              <Button variant="default" onClick={onCancel}>Cancel</Button>
            </Group>
          </Stack>
        </Alert>
      ) : (
        <Group>
          <Button loading={busy} onClick={() => apply(false)}>Apply</Button>
          <Button variant="default" onClick={onCancel}>Cancel</Button>
        </Group>
      )}
    </Stack>
  );
}
