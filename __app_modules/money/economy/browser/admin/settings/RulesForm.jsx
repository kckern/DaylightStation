/**
 * Rules: the policies (what may happen, when, how much) and the gate names
 * they test (a gate maps to a state-gates entitlement).
 *
 * A policy's `when` is a list of conditions, all of which must hold; a
 * condition can instead be "any of" a list of conditions. Each condition
 * edits the keys the policy engine reads (domain/market/policyEngine.mjs);
 * keys it does not show (learner, person, device, market_open,
 * reserve_min_usd, per_person_override) are kept as they are.
 */
import { Group, SegmentedControl, Stack, Text } from '@mantine/core';
import {
  CoinMapF, ListRows, MapRows, MultiF, NumF, Row, Section, SelF, TagsF, TextF, binder, useFieldMeta,
} from './fields.jsx';
import { CHECK_AT, DAYS, DAY_TYPES, LIMIT_PERIODS, ON_FAIL } from './areas.js';

/** `x` or `[x, y]` → a list; a list of one is written back as the bare value. */
const asList = (v) => (v == null ? [] : [].concat(v));
const fromList = (l) => (!l || !l.length ? undefined : l.length === 1 ? l[0] : l);

function Condition({ cond, setCond, path, ctx, depth, replace }) {
  const b = binder(cond, setCond, path);
  const currencies = Object.keys(ctx.currencies || {});
  const isAny = Array.isArray(cond.any);
  return (
    <Stack gap="xs">
      {depth === 0 && (
        <SegmentedControl size="xs" value={isAny ? 'any' : 'all'} aria-label="Condition type"
          data={[{ value: 'all', label: 'All of these' }, { value: 'any', label: 'Any of' }]}
          onChange={(v) => {
            if (v === 'any') setCond({ any: [Object.fromEntries(Object.entries(cond).filter(([k]) => k !== 'any'))] });
            // Back to "all of": every alternative is kept, each as its own condition.
            else replace(cond.any?.length ? cond.any : [{}]);
          }} />
      )}
      {isAny ? (
        <ListRows label="Any of" compact addLabel="Add alternative" newItem={{}} {...b('any')}>
          {(c, setC, p) => <Condition cond={c || {}} setCond={setC} path={p} ctx={ctx} depth={depth + 1} />}
        </ListRows>
      ) : (
        <>
          <Row>
            <TagsF label="Day types" data={DAY_TYPES} {...b('day_type')} />
            <MultiF label="Days" data={DAYS} {...b('days')} />
            <TextF label="From (HH:MM)" placeholder="15:30" {...b('time_after')} />
            <TextF label="Until (HH:MM)" placeholder="20:00" {...b('time_before')} />
          </Row>
          <Row>
            <SelF label="Gate open" data={Object.keys(ctx.gates || {})} {...b('gate')} />
            <SelF label="Switch on" data={['spending_paused']} {...b('switch')} />
          </Row>
          <CoinMapF label="Amount over" currencies={currencies} {...b('amount_over')} />
          <CoinMapF label="Keeps at least (min remaining)" currencies={currencies} {...b('min_remaining')} />
        </>
      )}
    </Stack>
  );
}

const LIMIT_UNITS = ['minutes', 'count', 'usd', 'percent_of_balance'];

/** `{per, <unit>: n}`: the unit is minutes, count, usd, percent_of_balance or a currency. */
function Limit({ limit, setLimit, path, currencies }) {
  const units = [...LIMIT_UNITS, ...currencies];
  const unit = Object.keys(limit).find((k) => units.includes(k)) || null;
  const meta = useFieldMeta(path, limit);
  const setUnit = (u) => {
    const next = { per: limit.per };
    if (u) next[u] = unit ? limit[unit] : 0;
    for (const [k, v] of Object.entries(limit)) if (k !== 'per' && !units.includes(k)) next[k] = v;
    setLimit(next);
  };
  return (
    <Group gap="xs" align="flex-end" wrap="wrap">
      <SelF label="Per" data={LIMIT_PERIODS} value={limit.per} onChange={(v) => setLimit({ ...limit, per: v })} path={`${path}.per`} w={130} />
      <SelF label="Of" data={units} value={unit} onChange={setUnit} path={`${path}.unit`} w={170} />
      {unit && <NumF label="At most" value={limit[unit]} onChange={(v) => setLimit({ ...limit, [unit]: v })} path={`${path}.${unit}`} w={120} />}
      {meta.error && <Text size="xs" c="red">{meta.error}</Text>}
    </Group>
  );
}

function Policy({ p, setP, path, ctx, index }) {
  const b = binder(p, setP, path);
  const currencies = Object.keys(ctx.currencies || {});
  const appliesTo = (key) => ({
    value: asList(p.applies_to?.[key]),
    onChange: (l) => {
      const next = { ...(p.applies_to || {}) };
      const v = fromList(l);
      if (v === undefined) delete next[key]; else next[key] = v;
      setP({ ...p, applies_to: Object.keys(next).length ? next : undefined });
    },
    path: `policies.${p.id}.applies_to.${key}`,
  });
  return (
    <Stack gap="xs" data-policy={p.id || index}>
      <Row>
        <TextF label="Id" {...b('id')} path={`policies[${index}].id`} />
        <TextF label="Message" multiline {...b('message')} />
      </Row>
      <Text size="sm" fw={500}>Applies to</Text>
      <Row>
        <TagsF label="Action" data={['purchase', 'transfer', 'cash-out', 'cash-in', 'deposit', 'trade', 'pool']} {...appliesTo('action')} />
        <MultiF label="Product" data={Object.keys(ctx.products || {})} {...appliesTo('product')} />
        <MultiF label="Offer" data={Object.keys(ctx.offers || {})} {...appliesTo('offer')} />
      </Row>
      <ListRows label="When (all must hold)" compact addLabel="Add condition" newItem={{}} {...b('when')}>
        {(c, setC, cp, i, replace) => <Condition cond={c || {}} setCond={setC} path={cp} ctx={ctx} depth={0} replace={replace} />}
      </ListRows>
      <ListRows label="Limits" compact addLabel="Add limit" newItem={{ per: 'week', count: 1 }} {...b('limits')}>
        {(l, setL, lp) => <Limit limit={l || {}} setLimit={setL} path={lp} currencies={currencies} />}
      </ListRows>
      <Row>
        <SelF label="On fail" data={ON_FAIL} placeholder="refuse" {...b('on_fail')} />
        <SelF label="On match" data={ON_FAIL} {...b('on_match')} />
        <MultiF label="Check at" data={CHECK_AT} {...b('check_at')} />
      </Row>
    </Stack>
  );
}

export default function RulesForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  return (
    <Stack gap="md">
      <Section title="Policies">
        <ListRows addLabel="Add policy" newItem={{ id: 'new-policy' }} {...b('policies')}
          errorPrefixes={(p, i) => [`policies[${i}]`, `policies.${p?.id}`]}>
          {(p, setP, path, i) => <Policy p={p || {}} setP={setP} path={path} ctx={ctx} index={i} />}
        </ListRows>
      </Section>
      <Section title="Gates">
        <Text size="xs" c="dimmed">A gate name a policy tests, and the state-gates entitlement that opens it.</Text>
        <MapRows newId="new-gate" newItem={{ entitlement: '' }} addLabel="Add gate" {...b('gates')}>
          {(g, setG, path) => <TextF label="Entitlement" placeholder="piano.games" {...binder(g || {}, setG, path)('entitlement')} />}
        </MapRows>
      </Section>
    </Stack>
  );
}
