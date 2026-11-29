/**
 * Earning: the household earn rules (domain/earnings/ruleset.mjs), one row
 * per rule — what it matches, what it pays, its makeup penalty and its caps —
 * saved as a whole document with PUT earn-rules (each save is a new numbered
 * revision; learner overrides are kept by the server). The history lists past
 * revisions; one can be loaded back into the editor and saved again.
 *
 * What-if: for a study week, what each child was paid against what the rules
 * in force would owe them, with the way to Corrections (backfill or reprice)
 * for that week.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ActionIcon, Alert, Anchor, Badge, Button, Group, NumberInput, Select, Stack, Table, Text, TextInput,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { LoadingState, ErrorState } from '@/lib/ui/states.jsx';
import { SectionCard } from '@/lib/ui/cards.jsx';
import { economyAdminApi } from '../economyAdminApi.js';
import {
  Amounts, LedgerNotSwitchedBanner, PersonBadge, formatWhen, journalNotLive, notifyFail, notifyOk, rosterKids, useLoad, usePageLogger,
} from '../components.jsx';

/** Which `match` key a kind reads (none for the day / week / ring kinds). */
export const MATCH_KEY = {
  unit: 'subject', 'section-day': 'subject', 'section-week': 'subject',
  'debrief-day': 'criterion', 'activity-days': 'activity', 'activity-contest': 'activity', milestone: 'activity',
};
const TIE_KINDS = new Set(['ring-contest', 'activity-contest']);
const DAYS_KINDS = new Set(['ring-days', 'activity-days']);
const editable = (r) => structuredClone(r);

/** "250:2, 500:3+1" ⇄ [{at: 250, reward: {silver: 2}}, {at: 500, reward: {silver: 3, gems: 1}}]. */
export function thresholdsText(list) {
  return (list || []).map((t) => `${t.at}:${t.reward?.silver ?? 0}${t.reward?.gems ? `+${t.reward.gems}` : ''}`).join(', ');
}
export function parseThresholds(text) {
  return String(text || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [at, pay = '0'] = s.split(':');
    const [silver, gems] = pay.split('+');
    return { at: Number(at), reward: { silver: Number(silver) || 0, ...(gems ? { gems: Number(gems) || 0 } : {}) } };
  });
}

const THRESHOLD = /^\s*\d+\s*:\s*\d+(\s*\+\s*\d+)?\s*$/;
/** Whether every part of the text is a whole `rings:silver(+gems)`. */
export const thresholdsComplete = (text) => String(text || '').split(',').filter((p) => p.trim()).every((p) => THRESHOLD.test(p));
const sameThresholds = (a, b) => thresholdsText(a) === thresholdsText(b);

/**
 * The ring thresholds as text. Typing keeps its own text and writes the
 * thresholds whenever the text is complete ("250:2, 5" is not yet); leaving
 * the field writes what it can read.
 */
function ThresholdsInput({ value, onChange, label }) {
  const [text, setText] = useState(thresholdsText(value));
  // Thresholds changed from outside (a revision loaded): show them.
  useEffect(() => {
    setText((t) => (sameThresholds(parseThresholds(t), value) ? t : thresholdsText(value)));
  }, [value]);
  return (
    <TextInput size="xs" aria-label={label} description="rings:silver(+gems), …" value={text}
      onChange={(e) => {
        const t = e.currentTarget.value;
        setText(t);
        if (thresholdsComplete(t) && !sameThresholds(parseThresholds(t), value)) onChange(parseThresholds(t));
      }}
      onBlur={() => { const parsed = parseThresholds(text); if (!sameThresholds(parsed, value)) onChange(parsed); setText(thresholdsText(parsed)); }} />
  );
}

/** `{percent}` | `{silver}` | null as a mode select and a number. */
function MakeupInput({ value, onChange, label, inherit = false }) {
  const mode = value?.percent != null ? 'percent' : value?.silver != null ? 'silver' : 'none';
  const n = value?.percent ?? value?.silver ?? '';
  return (
    <Group gap={4} wrap="nowrap">
      <Select size="xs" w={140} aria-label={`${label} kind`} value={mode} allowDeselect={false}
        data={[{ value: 'none', label: inherit ? 'Household' : 'None' }, { value: 'percent', label: 'Percent' }, { value: 'silver', label: 'Silver' }]}
        onChange={(m) => onChange(m === 'none' ? null : { [m]: Number(n) || 0 })} />
      {mode !== 'none' && (
        <NumberInput size="xs" w={80} aria-label={label} min={0} max={mode === 'percent' ? 100 : undefined} allowDecimal={false}
          value={n} onChange={(v) => onChange({ [mode]: Number(v) || 0 })} />
      )}
    </Group>
  );
}

function RuleRow({ rule, setRule, remove, kinds }) {
  const set = (k, v) => { const next = { ...rule }; if (v === undefined || v === null || v === '') delete next[k]; else next[k] = v; setRule(next); };
  const matchKey = MATCH_KEY[rule.kind];
  const reward = rule.reward || {};
  const setReward = (c, v) => set('reward', { ...reward, [c]: Number(v) || 0 });
  return (
    <Table.Tr data-rule={rule.id}>
      <Table.Td>
        <Stack gap={4}>
          <TextInput size="xs" aria-label={`${rule.id} label`} value={rule.label ?? ''} onChange={(e) => set('label', e.currentTarget.value)} />
          <Text size="xs" c="dimmed"><code>{rule.id}</code></Text>
        </Stack>
      </Table.Td>
      <Table.Td>
        <Select size="xs" w={150} aria-label={`${rule.id} kind`} data={kinds} value={rule.kind} allowDeselect={false} onChange={(k) => set('kind', k)} />
        {matchKey && (
          <TextInput size="xs" mt={4} aria-label={`${rule.id} ${matchKey}`} placeholder={matchKey} value={rule.match?.[matchKey] ?? ''}
            onChange={(e) => {
              // An empty field removes the key, so the server names it as missing.
              const match = { ...(rule.match || {}) };
              const v = e.currentTarget.value;
              if (v === '') delete match[matchKey]; else match[matchKey] = v;
              set('match', match);
            }} />
        )}
      </Table.Td>
      <Table.Td>
        <Group gap={4} wrap="nowrap">
          <NumberInput size="xs" w={70} aria-label={`${rule.id} silver`} min={0} allowDecimal={false} value={reward.silver ?? 0} onChange={(v) => setReward('silver', v)} />
          <Text size="xs">silver</Text>
          <NumberInput size="xs" w={60} aria-label={`${rule.id} gems`} min={0} allowDecimal={false} value={reward.gems ?? 0} onChange={(v) => setReward('gems', v)} />
          <Text size="xs">gems</Text>
        </Group>
        {rule.kind === 'ring-threshold' && (
          <Stack gap={4} mt={4}>
            <Group gap={4} wrap="nowrap">
              <NumberInput size="xs" w={70} aria-label={`${rule.id} silver per`} value={rule.rate?.silver ?? 0} onChange={(v) => set('rate', { ...(rule.rate || {}), silver: Number(v) || 0 })} />
              <Text size="xs">silver per</Text>
              <NumberInput size="xs" w={80} aria-label={`${rule.id} rings`} min={1} value={rule.rate?.rings ?? 1} onChange={(v) => set('rate', { ...(rule.rate || {}), rings: Number(v) || 1 })} />
              <Text size="xs">rings</Text>
            </Group>
            <ThresholdsInput label={`${rule.id} thresholds`} value={rule.thresholds} onChange={(t) => set('thresholds', t)} />
          </Stack>
        )}
      </Table.Td>
      <Table.Td><MakeupInput label={`${rule.id} makeup`} inherit value={rule.makeup} onChange={(v) => set('makeup', v)} /></Table.Td>
      <Table.Td>
        <Stack gap={4}>
          {rule.kind === 'milestone' && (
            <NumberInput size="xs" w={110} aria-label={`${rule.id} cap`} placeholder="no cap" min={1} max={50} allowDecimal={false}
              value={rule.cap?.count ?? ''} onChange={(v) => set('cap', v === '' ? undefined : { per: 'week', count: Number(v) })} />
          )}
          {DAYS_KINDS.has(rule.kind) && (
            <NumberInput size="xs" w={110} aria-label={`${rule.id} days`} description="days" min={1} max={7} allowDecimal={false}
              value={rule.days ?? ''} onChange={(v) => set('days', v === '' ? undefined : Number(v))} />
          )}
          {rule.kind === 'ring-days' && (
            <NumberInput size="xs" w={110} aria-label={`${rule.id} min rings`} description="min rings" min={1} allowDecimal={false}
              value={rule.min ?? ''} onChange={(v) => set('min', v === '' ? undefined : Number(v))} />
          )}
          {TIE_KINDS.has(rule.kind) && (
            <Select size="xs" w={110} aria-label={`${rule.id} tie`} data={['all', 'split', 'none']} value={rule.tie ?? 'all'} onChange={(v) => set('tie', v)} />
          )}
          {rule.effective && <Text size="xs" c="dimmed">{rule.effective.from || '…'} → {rule.effective.to || '…'}</Text>}
        </Stack>
      </Table.Td>
      <Table.Td><ActionIcon variant="subtle" color="red" aria-label={`Remove ${rule.id}`} onClick={remove}><IconTrash size={14} /></ActionIcon></Table.Td>
    </Table.Tr>
  );
}

function AddRule({ kinds, taken, onAdd }) {
  const [id, setId] = useState('');
  const [kind, setKind] = useState('day-met');
  const ok = /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && !taken.includes(id);
  return (
    <Group gap="xs" align="flex-end">
      <TextInput size="xs" label="New rule id" placeholder="lowercase-slug" value={id} onChange={(e) => setId(e.currentTarget.value)}
        error={id && !ok ? (taken.includes(id) ? 'That id is taken' : 'Lowercase letters, digits and dashes') : null} />
      <Select size="xs" label="Kind" data={kinds} value={kind} onChange={(k) => setKind(k || 'day-met')} allowDeselect={false} />
      <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} disabled={!ok}
        onClick={() => { onAdd({ id, label: id, kind, reward: { silver: 1, gems: 0 } }); setId(''); }}>Add rule</Button>
    </Group>
  );
}

/**
 * One what-if row's difference per currency: rows are
 * `{ paid: { silver, gems… }, owed: { silver, gems… } }`; every currency
 * either side names counts, silver always.
 */
export function rowDiff(r) {
  const currencies = [...new Set(['silver', ...Object.keys(r?.paid || {}), ...Object.keys(r?.owed || {})])];
  const diff = Object.fromEntries(currencies.map((c) => [c, Math.round(((Number(r?.owed?.[c]) || 0) - (Number(r?.paid?.[c]) || 0)) * 1e6) / 1e6]));
  return { currencies, diff };
}
/**
 * Where a what-if row leads: Reprice when silver was overpaid (it claws back
 * silver only), Backfill when anything is owed, Adjust (the child's page)
 * when only gems were overpaid; nothing without a difference.
 */
export function whatIfAction(d, changed) {
  if (!changed.length) return null;
  if (d.diff.silver < 0) return { kind: 'reprice', label: 'Reprice…' };
  if (changed.some((c) => d.diff[c] > 0)) return { kind: 'backfill', label: 'Backfill…' };
  return { kind: 'adjust', label: 'Adjust…' };
}
const pick = (m, keys) => Object.fromEntries(keys.map((k) => [k, Number(m?.[k]) || 0]));

function WhatIf({ logger }) {
  const [week, setWeek] = useState('');
  const [asked, setAsked] = useState(null);
  const { value: overview } = useLoad(() => economyAdminApi.overview());
  const names = Object.fromEntries(rosterKids(overview).map((k) => [k.person, k.name]));
  const { loading, value, error, reload } = useLoad(
    () => (asked === null ? Promise.resolve({ ok: true, value: null }) : economyAdminApi.earnRules.whatIf(asked || undefined)),
    [asked],
  );
  // Until the ledger switch "paid" is the journal's, not the children's coins.
  const ledgerStore = value?.ledgerStore ?? overview?.ledgerStore;
  const notLive = journalNotLive(ledgerStore);
  const run = () => { logger.info('economy.admin.earn-rules.what-if', { week: week || null }); setAsked(week); };
  return (
    <SectionCard title="What if">
      <Stack gap="sm">
        <LedgerNotSwitchedBanner ledgerStore={ledgerStore} />
        <Group align="flex-end" gap="sm">
          <TextInput type="date" label="Study week (any day of it; empty: this week)" value={week} onChange={(e) => setWeek(e.currentTarget.value)} />
          <Button size="sm" variant="default" onClick={run}>Compare</Button>
        </Group>
        {asked !== null && (loading && !value ? <LoadingState label="the what-if" /> : error ? <ErrorState label="The what-if" error={error} onRetry={reload} /> : (
          (value?.rows || []).length === 0 ? <Text size="sm">Nobody to compare for that week.</Text> : (
            <Table aria-label="What if">
              <Table.Thead><Table.Tr><Table.Th>Who</Table.Th><Table.Th>Week</Table.Th><Table.Th>Paid · under current rules · difference</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {value.rows.map((r) => {
                  const unknown = r.owed == null;
                  const d = rowDiff(r);
                  const changed = unknown ? [] : d.currencies.filter((c) => d.diff[c] !== 0);
                  const action = whatIfAction(d, changed);
                  const kidLink = `/admin/economy/kids/${encodeURIComponent(r.person)}`;
                  return (
                    <Table.Tr key={`${r.person}-${r.week}`} data-person={r.person}>
                      <Table.Td><PersonBadge id={r.person} name={names[r.person]} size={22} /></Table.Td>
                      <Table.Td>{r.week}</Table.Td>
                      <Table.Td>
                        <Group gap={6} wrap="wrap">
                          <Text size="sm">paid</Text><Amounts values={pick(r.paid, d.currencies)} />
                          {unknown ? <Text size="sm" c="dimmed">· not compared: the earnings preview does not know this child</Text> : (
                            <>
                              <Text size="sm">· under current rules</Text><Amounts values={pick(r.owed, d.currencies)} />
                              <Text size="sm">·</Text>
                              {notLive ? <Text size="sm" c="dimmed">not compared until the ledger switch</Text>
                                : changed.length === 0 ? <Badge variant="light" color="green">no difference</Badge>
                                  : <Amounts values={pick(d.diff, changed)} signed />}
                            </>
                          )}
                        </Group>
                      </Table.Td>
                      <Table.Td>
                        {action && (notLive ? (
                          <Text size="sm" c="dimmed" aria-disabled="true" title="Corrections wait for the ledger switch">{action.label}</Text>
                        ) : action.kind === 'adjust' ? (
                          <Anchor component={Link} size="sm" to={kidLink} title="Reprice takes back silver only; gems are corrected with an adjustment">Adjust…</Anchor>
                        ) : (
                          <Anchor component={Link} size="sm"
                            to={`/admin/economy/corrections?kind=${action.kind}&week=${encodeURIComponent(r.week)}&person=${encodeURIComponent(r.person)}`}>
                            {action.label}
                          </Anchor>
                        ))}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          )
        ))}
        {asked !== null && (value?.rows || []).length > 0 && (
          <Text size="xs" c="dimmed" data-testid="what-if-note">
            Backfill pays only the earning lines the payout has not paid yet; a week left short by an undone backfill or a reversal
            plans nothing there, so use Adjust on the child's page. Reprice takes back silver only; a gems difference is an adjustment too.
          </Text>
        )}
      </Stack>
    </SectionCard>
  );
}

function History({ onLoad }) {
  const { loading, value, error, reload } = useLoad(() => economyAdminApi.earnRules.history());
  if (loading && !value) return <LoadingState label="earn rule history" />;
  if (error) return <ErrorState label="The earn rule history" error={error} onRetry={reload} />;
  if (!(value || []).length) return <Text size="sm">No earlier revisions.</Text>;
  return (
    <Table aria-label="Earn rule history">
      <Table.Thead><Table.Tr><Table.Th>Revision</Table.Th><Table.Th>Saved</Table.Th><Table.Th>Rules</Table.Th><Table.Th /></Table.Tr></Table.Thead>
      <Table.Tbody>
        {value.map((h) => (
          <Table.Tr key={h.revision}>
            <Table.Td>{h.revision}</Table.Td>
            <Table.Td><Text size="sm">{formatWhen(h.revisedAt)}</Text><Text size="xs" c="dimmed">{h.revisedBy || '—'}</Text></Table.Td>
            <Table.Td>{(h.rules || []).length}</Table.Td>
            <Table.Td><Button size="xs" variant="light" onClick={() => onLoad(h)}>Load into editor</Button></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

export default function EarnRulesForm() {
  const logger = usePageLogger('settings-earning');
  const { loading, value, error, reload } = useLoad(() => economyAdminApi.earnRules.get());
  const [rules, setRules] = useState(null);
  const [makeup, setMakeup] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [loadedFrom, setLoadedFrom] = useState(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => { logger.info('economy.admin.earn-rules.mounted', {}); }, [logger]);
  const ruleset = value?.ruleset;
  useEffect(() => {
    if (!ruleset) return;
    setRules(ruleset.rules.map(editable)); setMakeup(ruleset.makeup ?? null); setDirty(false); setLoadedFrom(null);
  }, [ruleset]);
  const kinds = useMemo(() => value?.kinds || [], [value]);

  if (loading && !value) return <LoadingState label="earn rules" />;
  if (error) return <ErrorState label="The earn rules" error={error} onRetry={reload} />;
  if (!rules) return <LoadingState label="earn rules" />;

  const edit = (next) => { setRules(next); setDirty(true); setRefusal(null); };
  const save = async () => {
    setBusy(true); setRefusal(null);
    logger.info('economy.admin.earn-rules.save', { rules: rules.length, from: ruleset.revision, loadedFrom });
    const r = await economyAdminApi.earnRules.replace({ rules, makeup });
    setBusy(false);
    if (!r.ok) { logger.warn('economy.admin.earn-rules.save.refused', { code: r.code }); setRefusal(r.message); return; }
    notifyOk('Earn rules saved', `Revision ${r.value.revision}.`);
    reload();
  };
  const loadRevision = (h) => {
    logger.info('economy.admin.earn-rules.load-revision', { revision: h.revision });
    setRules((h.rules || []).map(editable)); setMakeup(h.makeup ?? null); setDirty(true); setLoadedFrom(h.revision);
  };

  return (
    <Stack gap="md" className="economy-admin-settings economy-admin-settings-earning">
      <Text size="sm">Revision {ruleset.revision}{ruleset.revisedAt ? `, saved ${formatWhen(ruleset.revisedAt)} by ${ruleset.revisedBy || '—'}` : ' (the built-in rules)'}.</Text>
      {loadedFrom != null && <Alert color="blue">Revision {loadedFrom} is loaded into the editor. Save makes it the next revision.</Alert>}
      <Group gap="sm" align="center">
        <Text size="sm" fw={500}>Makeup work (household)</Text>
        <MakeupInput label="household makeup" value={makeup} onChange={(v) => { setMakeup(v); setDirty(true); }} />
      </Group>
      <Table aria-label="Earn rules" withTableBorder>
        <Table.Thead>
          <Table.Tr><Table.Th>Rule</Table.Th><Table.Th>Kind · match</Table.Th><Table.Th>Pays</Table.Th><Table.Th>Makeup</Table.Th><Table.Th>Caps · days · ties</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rules.map((rule, i) => (
            <RuleRow key={rule.id} rule={rule} kinds={kinds}
              setRule={(next) => edit(rules.map((r, j) => (j === i ? next : r)))}
              remove={() => edit(rules.filter((_, j) => j !== i))} />
          ))}
        </Table.Tbody>
      </Table>
      <AddRule kinds={kinds} taken={rules.map((r) => r.id)} onAdd={(r) => edit([...rules, r])} />
      {refusal && <Alert color="red" title="Not saved">{refusal}</Alert>}
      <Group>
        <Button onClick={save} loading={busy} disabled={!dirty}>Save</Button>
        <Button variant="subtle" onClick={() => { setRules(ruleset.rules.map(editable)); setMakeup(ruleset.makeup ?? null); setDirty(false); setLoadedFrom(null); setRefusal(null); }} disabled={!dirty}>Revert</Button>
        <Button variant="subtle" onClick={() => setShowHistory((v) => !v)}>{showHistory ? 'Hide history' : 'History'}</Button>
      </Group>
      {showHistory && <SectionCard title="History"><History onLoad={loadRevision} /></SectionCard>}
      <WhatIf logger={logger} />
    </Stack>
  );
}
