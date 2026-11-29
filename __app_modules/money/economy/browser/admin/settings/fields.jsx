/**
 * Field pieces the settings forms are built from. Every field edits one path
 * of the area's local copy through a binder: `bind('metered.settle_step_ms')`
 * → { value, onChange, path }. Clearing a field removes the key, so the
 * setting falls back to its default (the form says which default).
 *
 * Errors come from the draft (`errors[].path`, dotted, lists as `[i]`): a
 * field shows the messages for its exact path; a row card shows everything
 * under its prefix.
 */
import { createContext, useContext, useEffect, useState } from 'react';
import {
  ActionIcon, Button, Card, Group, MultiSelect, NumberInput, Select, Stack, TagsInput, Text, TextInput, Textarea,
} from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from '@tabler/icons-react';

/* ---------- immutable paths ---------- */

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

export const splitPath = (path) => (Array.isArray(path) ? path : String(path).split('.').filter((p) => p !== ''));

export function getIn(obj, path) {
  return splitPath(path).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** A copy of `obj` with `path` set to `value`; `undefined` removes the key. */
export function setIn(obj, path, value) {
  const [k, ...rest] = splitPath(path);
  if (k === undefined) return value;
  const base = Array.isArray(obj) ? [...obj] : isObj(obj) ? { ...obj } : {};
  const next = rest.length ? setIn(base[k], rest, value) : value;
  if (next === undefined) {
    if (Array.isArray(base)) base[k] = undefined; else delete base[k];
  } else base[k] = next;
  return base;
}

/** A binder over `value`, reporting changes through `onChange`; `prefix` makes error paths absolute. */
export function binder(value, onChange, prefix = '') {
  return (rel) => ({
    value: getIn(value, rel),
    onChange: (v) => onChange(setIn(value, rel, v)),
    path: prefix ? `${prefix}.${rel}` : rel,
  });
}

/* ---------- context: errors and defaults ---------- */

export const SettingsFormContext = createContext({ errors: [], defaultsUsed: [], defaults: {} });

const fmt = (v) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export function useFieldMeta(path, value) {
  const { errors, defaultsUsed, defaults } = useContext(SettingsFormContext);
  const own = (errors || []).filter((e) => e.path === path).map((e) => e.message);
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
  // A default covers its whole subtree: `metered` on default puts `metered.settle_step_ms` on default too.
  const onDefault = empty && path && (defaultsUsed || []).some((d) => path === d || path.startsWith(`${d}.`) || path.startsWith(`${d}[`));
  const def = onDefault ? getIn(defaults, path) : undefined;
  return {
    error: own.length ? own.join('; ') : null,
    description: onDefault ? `On default: ${fmt(def) || '(none)'}` : undefined,
  };
}

/** Every draft error under `prefix` (a row card's errors). */
export function RowErrors({ prefixes }) {
  const { errors } = useContext(SettingsFormContext);
  const list = (errors || []).filter((e) => prefixes.some((p) => e.path === p || e.path.startsWith(`${p}.`) || e.path.startsWith(`${p}[`)));
  if (!list.length) return null;
  return (
    <Stack gap={2} role="alert">
      {list.map((e, i) => <Text key={`${e.path}-${i}`} size="xs" c="red"><code>{e.path}</code>: {e.message}</Text>)}
    </Stack>
  );
}

/* ---------- fields ---------- */

export function TextF({ label, value, onChange, path, multiline = false, ...rest }) {
  const meta = useFieldMeta(path, value);
  const Comp = multiline ? Textarea : TextInput;
  return (
    <Comp label={label} value={value ?? ''} error={meta.error} description={meta.description}
      onChange={(e) => { const v = e.currentTarget.value; onChange(v === '' ? undefined : v); }}
      {...(multiline ? { autosize: true, minRows: 1 } : {})} {...rest} />
  );
}

/** A NumberInput value as a number, or undefined for empty / not a number. */
export const toNumber = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? undefined : Number(v));

export function NumF({ label, value, onChange, path, ...rest }) {
  const meta = useFieldMeta(path, value);
  return (
    <NumberInput label={label} value={value ?? ''} error={meta.error} description={meta.description}
      onChange={(v) => onChange(toNumber(v))} {...rest} />
  );
}

/** A number stored in ms, edited in `unit` (s, min, h or d). `note` is said under it (e.g. "applies after a restart"). */
const MS = { s: 1000, min: 60000, h: 3600000, d: 86400000 };
export function MsF({ label, value, onChange, path, unit = 's', note = null, ...rest }) {
  const meta = useFieldMeta(path, value);
  const k = MS[unit];
  const description = [meta.description ? `${meta.description} ms` : null, note].filter(Boolean).join(' · ') || undefined;
  return (
    <NumberInput label={`${label} (${unit})`} value={value == null ? '' : value / k} error={meta.error}
      description={description} min={0}
      onChange={(v) => { const n = toNumber(v); onChange(n === undefined ? undefined : Math.round(n * k)); }} {...rest} />
  );
}

const opts = (data) => (data || []).map((d) => (typeof d === 'string' ? { value: d, label: d } : d));

export function SelF({ label, value, onChange, path, data, ...rest }) {
  const meta = useFieldMeta(path, value);
  const list = opts(data);
  // A value the list does not know (a hand edit) stays visible and selectable.
  const shown = value == null ? null : String(value);
  const all = shown && !list.some((o) => o.value === shown) ? [...list, { value: shown, label: `${shown} (unknown)` }] : list;
  return (
    <Select label={label} data={all} value={shown} clearable error={meta.error} description={meta.description}
      onChange={(v) => onChange(v ?? undefined)} {...rest} />
  );
}

/** A list from a fixed vocabulary. An empty list removes the key. */
export function MultiF({ label, value, onChange, path, data, ...rest }) {
  const meta = useFieldMeta(path, value);
  const v = value == null ? [] : [].concat(value).map(String);
  const list = opts(data);
  const all = [...list, ...v.filter((x) => !list.some((o) => o.value === x)).map((x) => ({ value: x, label: `${x} (unknown)` }))];
  return (
    <MultiSelect label={label} data={all} value={v} error={meta.error} description={meta.description} clearable searchable
      onChange={(next) => onChange(next.length ? next : undefined)} {...rest} />
  );
}

/** A list of free strings, with suggestions. */
export function TagsF({ label, value, onChange, path, data = [], ...rest }) {
  const meta = useFieldMeta(path, value);
  const v = value == null ? [] : [].concat(value).map(String);
  return (
    <TagsInput label={label} data={data} value={v} error={meta.error} description={meta.description} clearable
      onChange={(next) => onChange(next.length ? next : undefined)} {...rest} />
  );
}

/** Yes / No, or cleared (on default). */
export function BoolF({ label, value, onChange, path, ...rest }) {
  const meta = useFieldMeta(path, value);
  return (
    <Select label={label} data={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} clearable
      value={value === true ? 'true' : value === false ? 'false' : null} error={meta.error} description={meta.description}
      onChange={(v) => onChange(v === 'true' ? true : v === 'false' ? false : undefined)} {...rest} />
  );
}

/** `{ <currency>: number }`, one input per currency. */
export function CoinMapF({ label, value, onChange, path, currencies }) {
  const meta = useFieldMeta(path, value);
  const v = isObj(value) ? value : {};
  const codes = [...new Set([...(currencies || []), ...Object.keys(v)])];
  const set = (c, n) => {
    const next = { ...v };
    const num = toNumber(n);
    if (num === undefined) delete next[c]; else next[c] = num;
    onChange(Object.keys(next).length ? next : undefined);
  };
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>{label}</Text>
      {meta.description && <Text size="xs" c="dimmed">{meta.description}</Text>}
      <Group gap="xs" wrap="wrap">
        {codes.length === 0 && <Text size="xs" c="dimmed">No currencies set up.</Text>}
        {codes.map((c) => (
          <NumberInput key={c} size="xs" w={120} label={c} aria-label={`${label}: ${c}`} value={v[c] ?? ''} onChange={(n) => set(c, n)} />
        ))}
      </Group>
      {meta.error && <Text size="xs" c="red">{meta.error}</Text>}
    </Stack>
  );
}

/**
 * Entitlement / voucher expiry: `none`, `{at: week-close}`, `{at: study-day-end}`
 * or `{after: 2d}`.
 */
export function ExpiresF({ label, value, onChange, path }) {
  const meta = useFieldMeta(path, value);
  const mode = value === 'none' ? 'none' : value?.at ? value.at : value?.after != null ? 'after' : null;
  const setMode = (m) => {
    if (!m) onChange(undefined);
    else if (m === 'none') onChange('none');
    else if (m === 'after') onChange({ after: value?.after || '1d' });
    else onChange({ at: m });
  };
  return (
    <Group gap="xs" align="flex-end" wrap="nowrap">
      <Select label={label} value={mode} onChange={setMode} clearable error={meta.error} description={meta.description}
        data={[{ value: 'none', label: 'Never' }, { value: 'week-close', label: 'At the week close' }, { value: 'study-day-end', label: 'At the end of the study day' }, { value: 'after', label: 'After…' }]} />
      {mode === 'after' && (
        <TextInput label="After" aria-label={`${label}: after`} value={value.after} placeholder="2d" w={90}
          onChange={(e) => onChange({ after: e.currentTarget.value })} />
      )}
    </Group>
  );
}

/** An ordered list from a vocabulary, with up / down / remove and add. */
export function OrderF({ label, value, onChange, path, data }) {
  const meta = useFieldMeta(path, value);
  const v = Array.isArray(value) ? value : [];
  const missing = (data || []).filter((d) => !v.includes(d));
  const move = (i, d) => { const n = [...v]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>{label}</Text>
      {meta.description && <Text size="xs" c="dimmed">{meta.description}</Text>}
      {v.map((x, i) => (
        <Group key={x} gap={4}>
          <Text size="sm" w={20}>{i + 1}.</Text><Text size="sm" w={110}>{x}</Text>
          <ActionIcon variant="subtle" aria-label={`Move ${x} up`} disabled={i === 0} onClick={() => move(i, -1)}><IconArrowUp size={14} /></ActionIcon>
          <ActionIcon variant="subtle" aria-label={`Move ${x} down`} disabled={i === v.length - 1} onClick={() => move(i, 1)}><IconArrowDown size={14} /></ActionIcon>
          <ActionIcon variant="subtle" color="red" aria-label={`Remove ${x}`} onClick={() => { const n = v.filter((y) => y !== x); onChange(n.length ? n : undefined); }}><IconTrash size={14} /></ActionIcon>
        </Group>
      ))}
      {missing.length > 0 && (
        <Group gap={4}>{missing.map((m) => <Button key={m} size="compact-xs" variant="light" onClick={() => onChange([...v, m])}>+ {m}</Button>)}</Group>
      )}
      {meta.error && <Text size="xs" c="red">{meta.error}</Text>}
    </Stack>
  );
}

/* ---------- rows ---------- */

const uniqueId = (taken, base) => {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
};

/**
 * A row's id. Typing an id another row has (or nothing) is not applied —
 * it would merge two rows into one — and says why; the old id stays.
 */
function RowId({ id, taken, onRename, label }) {
  const [text, setText] = useState(id);
  useEffect(() => { setText(id); }, [id]);
  const problem = !text.trim() ? 'An id is required' : text !== id && taken.includes(text) ? 'Another row has this id' : null;
  return (
    <TextInput label="Id" aria-label={label} value={text} w={220} error={problem}
      onChange={(e) => {
        const v = e.currentTarget.value;
        setText(v);
        if (v.trim() && (v === id || !taken.includes(v))) onRename(v);
      }} />
  );
}

/**
 * A keyed map (`{ id: item }`) as cards: rename an id in place (order kept),
 * remove, add. `children(item, setItem, itemPath, id)` renders one item.
 */
export function MapRows({ label, value, onChange, path, newId = 'new', newItem = {}, addLabel = 'Add', children }) {
  const meta = useFieldMeta(path, value);
  const entries = Object.entries(isObj(value) ? value : {});
  const write = (list) => onChange(list.length ? Object.fromEntries(list) : undefined);
  const rename = (i, id) => write(entries.map((e, j) => (j === i ? [id, e[1]] : e)));
  const setItem = (i) => (item) => write(entries.map((e, j) => (j === i ? [e[0], item] : e)));
  const remove = (i) => write(entries.filter((_, j) => j !== i));
  const add = () => write([...entries, [uniqueId(entries.map((e) => e[0]), newId), structuredClone(newItem)]]);
  return (
    <Stack gap="sm">
      {label && <Text fw={600}>{label}</Text>}
      {meta.description && <Text size="xs" c="dimmed">{meta.description}</Text>}
      {meta.error && <Text size="xs" c="red">{meta.error}</Text>}
      {entries.map(([id, item], i) => (
        // eslint-disable-next-line react/no-array-index-key -- the index keeps a renamed row mounted
        <Card key={i} withBorder padding="sm" data-row={id}>
          <Stack gap="xs">
            <Group justify="space-between" align="flex-end">
              <RowId id={id} label={`${label || path} id`} taken={entries.map((e) => e[0]).filter((x) => x !== id)} onRename={(v) => rename(i, v)} />
              <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => remove(i)} aria-label={`Remove ${id}`}>Remove</Button>
            </Group>
            {children(item, setItem(i), `${path}.${id}`, id)}
            <RowErrors prefixes={[`${path}.${id}`]} />
          </Stack>
        </Card>
      ))}
      <Group><Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={add}>{addLabel}</Button></Group>
    </Stack>
  );
}

/**
 * A list as cards: remove, add. `children(item, setItem, itemPath, i, replace)`
 * renders one item; `replace(items)` puts several items in its place.
 */
export function ListRows({ label, value, onChange, path, newItem = {}, addLabel = 'Add', children, compact = false, errorPrefixes }) {
  const meta = useFieldMeta(path, value);
  const list = Array.isArray(value) ? value : [];
  const write = (next) => onChange(next.length ? next : undefined);
  const setItem = (i) => (item) => write(list.map((x, j) => (j === i ? item : x)));
  const replace = (i) => (items) => write([...list.slice(0, i), ...items, ...list.slice(i + 1)]);
  return (
    <Stack gap="xs">
      {label && <Text fw={600} size={compact ? 'sm' : undefined}>{label}</Text>}
      {meta.description && <Text size="xs" c="dimmed">{meta.description}</Text>}
      {meta.error && <Text size="xs" c="red">{meta.error}</Text>}
      {list.map((item, i) => (
        // eslint-disable-next-line react/no-array-index-key -- rows have no id of their own
        <Card key={i} withBorder padding={compact ? 'xs' : 'sm'}>
          <Group align="flex-start" wrap="nowrap" gap="xs">
            <Stack gap="xs" style={{ flex: 1 }}>
              {children(item, setItem(i), `${path}[${i}]`, i, replace(i))}
              <RowErrors prefixes={errorPrefixes ? errorPrefixes(item, i) : [`${path}[${i}]`]} />
            </Stack>
            <ActionIcon variant="subtle" color="red" aria-label={`Remove ${label || path} ${i + 1}`} onClick={() => write(list.filter((_, j) => j !== i))}><IconTrash size={14} /></ActionIcon>
          </Group>
        </Card>
      ))}
      <Group><Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => write([...list, structuredClone(newItem)])}>{addLabel}</Button></Group>
    </Stack>
  );
}

/** A labelled group of fields laid out in a wrapping row. */
export function Row({ children }) {
  return <Group align="flex-start" gap="sm" wrap="wrap" grow>{children}</Group>;
}

export function Section({ title, children }) {
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Text fw={700}>{title}</Text>
        {children}
      </Stack>
    </Card>
  );
}
