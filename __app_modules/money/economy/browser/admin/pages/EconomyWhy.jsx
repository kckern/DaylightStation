/**
 * Economy Admin: why. For one child at one instant (default now), every
 * offer with its price in each coin (or why it has none), the policy outcome
 * and the message the child would see, and each offer's trace: the policies
 * in order, what each decided and why, with a limit's remaining and ceiling.
 * Usage and balances are as of now; only the calendar moves to the instant.
 */
import { Fragment, useEffect, useState } from 'react';
import { Alert, Badge, Button, Group, Select, Stack, Table, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { LoadingState, ErrorState, EmptyState } from '@/lib/ui/states.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import { Amount, formatWhen, rosterKids, useLoad, usePageLogger } from '../components.jsx';

const OUTCOME_COLOR = { allow: 'green', refuse: 'red', 'parent-approval': 'orange', 'quote-only': 'blue' };
const pad = (n) => String(n).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nowTime = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The moment as the server judged it, in household time: "Saturday 2026-11-29 15:00 · weekend". */
export function calendarText(cal) {
  if (!cal) return null;
  const hm = Number.isFinite(cal.minutes) ? `${pad(Math.floor(cal.minutes / 60))}:${pad(cal.minutes % 60)}` : '';
  const day = typeof cal.weekday === 'number' ? WEEKDAYS[cal.weekday] : cal.weekday;
  return [[day, cal.date, hm].filter(Boolean).join(' '), cal.dayType].filter(Boolean).join(' · ');
}

/** The chosen date and time in this browser's timezone, as an ISO instant. */
export const instantOf = (date, time) => new Date(`${date}T${time || '00:00'}:00`).toISOString();

export function OutcomeBadge({ outcome }) {
  return <Badge color={OUTCOME_COLOR[outcome] || 'gray'} variant="light">{outcome}</Badge>;
}

function limitText(t) {
  if (!t.limit) return null;
  const { per, ...rest } = t.limit;
  const ceiling = Object.entries(rest).filter(([k]) => !['product', 'offer', 'action', 'direction'].includes(k)).map(([k, v]) => `${v} ${k}`).join(', ');
  const parts = [];
  if (t.remaining != null) parts.push(`${t.remaining} remaining`);
  if (ceiling) parts.push(`limit ${ceiling}${per ? ` per ${per}` : ''}`);
  if (t.used != null) parts.push(`${t.used} used`);
  return parts.join(' · ');
}

function Trace({ trace }) {
  if (!trace?.length) return <Text size="sm" c="dimmed">No policies applied.</Text>;
  return (
    <Table withTableBorder aria-label="Trace">
      <Table.Thead><Table.Tr><Table.Th>Policy</Table.Th><Table.Th>Result</Table.Th><Table.Th>Why</Table.Th><Table.Th>Remaining / limit</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {trace.map((t, i) => (
          <Table.Tr key={`${t.policy}-${i}`}>
            <Table.Td><code>{t.policy}</code></Table.Td>
            <Table.Td>{t.result}</Table.Td>
            <Table.Td>{t.why || '—'}</Table.Td>
            <Table.Td>{limitText(t) || '—'}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Offers({ offers }) {
  const [open, setOpen] = useState({});
  if (!offers.length) return <EmptyState title="No offers configured" />;
  return (
    <Table aria-label="Offers">
      <Table.Thead>
        <Table.Tr><Table.Th /><Table.Th>Offer</Table.Th><Table.Th>Prices</Table.Th><Table.Th>Outcome</Table.Th><Table.Th>Message</Table.Th></Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {offers.map((o) => (
          <Fragment key={o.offer}>
            <Table.Tr data-offer={o.offer}>
              <Table.Td>
                <UnstyledButton aria-label={`Trace for ${o.label}`} aria-expanded={!!open[o.offer]} onClick={() => setOpen((s) => ({ ...s, [o.offer]: !s[o.offer] }))}>
                  {open[o.offer] ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                </UnstyledButton>
              </Table.Td>
              <Table.Td><Text size="sm" fw={500}>{o.label}</Text><Text size="xs" c="dimmed"><code>{o.offer}</code></Text></Table.Td>
              <Table.Td>
                <Stack gap={2}>
                  {(o.prices || []).map((p) => (p.error
                    ? <Text key={p.currency} size="xs" c="red">{p.currency}: {p.error}</Text>
                    : <Amount key={p.currency} currency={p.currency} n={p.amount} />))}
                </Stack>
              </Table.Td>
              <Table.Td><OutcomeBadge outcome={o.outcome} /></Table.Td>
              <Table.Td><Text size="sm">{o.message || '—'}</Text></Table.Td>
            </Table.Tr>
            {open[o.offer] && (
              <Table.Tr><Table.Td /><Table.Td colSpan={4}><Trace trace={o.trace} /></Table.Td></Table.Tr>
            )}
          </Fragment>
        ))}
      </Table.Tbody>
    </Table>
  );
}

export default function EconomyWhy() {
  const logger = usePageLogger('why');
  const { value: overview } = useLoad(() => economyAdminApi.overview());
  const kids = rosterKids(overview);
  const personOptions = kids.map((k) => ({ value: k.person, label: k.name || k.person }));
  const [person, setPerson] = useState('');
  const [date, setDate] = useState(() => today());
  const [time, setTime] = useState(() => nowTime());
  const [state, setState] = useState({ loading: false, value: null, error: null });
  const names = Object.fromEntries(kids.map((k) => [k.person, k.name]));

  useEffect(() => { logger.info('economy.admin.why.mounted', {}); }, [logger]);

  const ask = async (e) => {
    e?.preventDefault?.();
    if (!person || !date) return;
    const at = instantOf(date, time);
    logger.info('economy.admin.why.ask', { person, at });
    setState((s) => ({ ...s, loading: true, error: null }));
    const r = await economyAdminApi.why({ person, at });
    if (!r.ok) logger.warn('economy.admin.why.refused', { person, code: r.code });
    setState(r.ok ? { loading: false, value: r.value, error: null } : { loading: false, value: null, error: r });
  };

  return (
    <Stack gap="md" className="economy-admin economy-admin-why">
      <Title order={2}>Why</Title>
      <Text size="sm" c="dimmed">Every offer for one child at one moment: its prices, what the policies decide and why. Usage and balances are as of now; only the calendar moves.</Text>
      <form onSubmit={ask}>
        <Group align="flex-end" gap="sm" wrap="wrap">
          <Select label="Child" data={personOptions} value={person || null} searchable onChange={(v) => setPerson(v || '')} />
          <TextInput label="Date" type="date" value={date} onChange={(e) => setDate(e.currentTarget.value)} />
          <TextInput label="Time" type="time" value={time} onChange={(e) => setTime(e.currentTarget.value)} />
          <Button type="submit" disabled={!person || !date} loading={state.loading}>Show</Button>
        </Group>
      </form>
      {state.loading && !state.value ? <LoadingState label="the offers" /> : state.error ? (
        state.error.status && state.error.status < 500
          ? <Alert color="red" title="Cannot answer">{state.error.message}</Alert>
          : <ErrorState label="Why" error={state.error} onRetry={ask} />
      ) : state.value ? (
        <Stack gap="xs">
          <Text size="sm" fw={500} aria-label="Judged moment">
            {names[state.value.person] || state.value.person} at {calendarText(state.value.calendar) || formatWhen(state.value.at)}
          </Text>
          <Text size="xs" c="dimmed">Household time, as the market's calendar read it ({formatWhen(state.value.at)} in this browser).</Text>
          <Offers offers={state.value.offers || []} />
        </Stack>
      ) : null}
    </Stack>
  );
}
