/**
 * Rates: the price sources (`price_sources`). One card per source; the
 * fields follow its kind: fixed value, a schedule of rules, a formula with a
 * clamp, a market feed, or a peg to another source.
 */
import { Group, Stack } from '@mantine/core';
import {
  BoolF, ListRows, MapRows, MultiF, NumF, Row, SelF, TagsF, TextF, binder, useFieldMeta,
} from './fields.jsx';
import { DAYS, DAY_TYPES, FEED_PROVIDERS, SOURCE_KINDS } from './areas.js';

/** Fields that belong to one kind; changing kind drops the others. */
const KIND_FIELDS = {
  fixed: ['value'],
  schedule: ['rules'],
  formula: ['expr', 'clamp'],
  feed: ['provider', 'symbol', 'pair', 'value', 'max_age_ms', 'hours'],
  peg: ['of', 'factor'],
};
const ALL_KIND_FIELDS = [...new Set(Object.values(KIND_FIELDS).flat())];

export function withKind(source, kind) {
  const keep = new Set(KIND_FIELDS[kind] || []);
  const out = { ...source, kind };
  for (const k of ALL_KIND_FIELDS) if (!keep.has(k)) delete out[k];
  return out;
}

function ClampF({ value, onChange, path }) {
  const meta = useFieldMeta(path, value);
  const [lo, hi] = Array.isArray(value) ? value : [undefined, undefined];
  const set = (a, b) => onChange(a == null && b == null ? undefined : [a ?? null, b ?? null]);
  const num = (v) => (v === '' || v == null ? undefined : Number(v));
  return (
    <Group gap="xs" align="flex-end">
      <NumF label="Clamp min" value={lo ?? undefined} onChange={(v) => set(num(v), hi)} path={`${path}[0]`} error={meta.error} />
      <NumF label="Clamp max" value={hi ?? undefined} onChange={(v) => set(lo, num(v))} path={`${path}[1]`} />
    </Group>
  );
}

function ScheduleRule({ rule, setRule, path }) {
  const b = binder(rule, setRule, path);
  return (
    <Stack gap="xs">
      <Row>
        <BoolF label="Otherwise (default rule)" {...b('default')} />
        <NumF label="Value" {...b('value')} />
      </Row>
      {!rule.default && (
        <Row>
          <MultiF label="Days" data={DAYS} {...b('days')} />
          <TagsF label="Day types" data={DAY_TYPES} {...b('day_type')} />
          <TextF label="From (HH:MM)" placeholder="15:30" {...b('time_after')} />
          <TextF label="Until (HH:MM)" placeholder="20:00" {...b('time_before')} />
        </Row>
      )}
    </Stack>
  );
}

function Source({ source, setSource, path, id, sourceIds }) {
  const b = binder(source, setSource, path);
  const kind = source?.kind;
  return (
    <Stack gap="xs">
      <Row>
        <SelF label="Kind" data={SOURCE_KINDS} value={kind} path={`${path}.kind`} onChange={(k) => setSource(withKind(source, k))} />
        <TextF label="Unit" placeholder="silver/min" {...b('unit')} />
      </Row>
      {kind === 'fixed' && <NumF label="Value" {...b('value')} />}
      {kind === 'schedule' && (
        <ListRows label="Rules (first match wins)" compact addLabel="Add rule" newItem={{ value: 1 }} {...b('rules')}>
          {(rule, setRule, rulePath) => <ScheduleRule rule={rule} setRule={setRule} path={rulePath} />}
        </ListRows>
      )}
      {kind === 'formula' && (
        <>
          <TextF label="Expression" multiline placeholder="game-time-base * 1.2" {...b('expr')} />
          <ClampF {...b('clamp')} />
        </>
      )}
      {kind === 'feed' && (
        <>
          <Row>
            <SelF label="Provider" data={FEED_PROVIDERS} {...b('provider')} />
            {source.provider === 'yahoo' && <TextF label="Symbol" placeholder="SPY" {...b('symbol')} />}
            {source.provider === 'stooq' && <TextF label="Symbol" placeholder="spy.us" {...b('symbol')} />}
            {source.provider === 'frankfurter' && <TextF label="Pair" placeholder="USD/KRW" {...b('pair')} />}
            {source.provider === 'static' && <NumF label="Value" {...b('value')} />}
          </Row>
          <Row>
            <NumF label="Max age (ms)" min={0} {...b('max_age_ms')} />
            <SelF label="Hours" data={[{ value: 'market', label: 'Market hours only' }]} placeholder="any time" {...b('hours')} />
          </Row>
        </>
      )}
      {kind === 'peg' && (
        <Row>
          <SelF label="Pegged to" data={sourceIds.filter((s) => s !== id)} {...b('of')} />
          <NumF label="Factor" {...b('factor')} />
        </Row>
      )}
    </Stack>
  );
}

export default function RatesForm({ value, onChange }) {
  const b = binder(value, onChange);
  const sourceIds = Object.keys(value.price_sources || {});
  return (
    <MapRows label="Price sources" newId="new-rate" newItem={{ kind: 'fixed', value: 1 }} addLabel="Add source" {...b('price_sources')}>
      {(source, setSource, path, id) => <Source source={source || {}} setSource={setSource} path={path} id={id} sourceIds={sourceIds} />}
    </MapRows>
  );
}
