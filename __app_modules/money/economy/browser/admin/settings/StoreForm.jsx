/**
 * Store: the products (what can be had) and the offers (how they are sold:
 * a package, a price per currency, the policies that gate it).
 */
import { Group, Stack, Text } from '@mantine/core';
import {
  BoolF, ExpiresF, MapRows, MultiF, NumF, Row, Section, SelF, TagsF, TextF, binder,
} from './fields.jsx';
import { PRODUCT_KINDS } from './areas.js';

function Product({ p, setP, path, ctx }) {
  const b = binder(p, setP, path);
  const voucher = p.kind === 'voucher' || p.kind === 'collective';
  return (
    <Stack gap="xs">
      <Row>
        <SelF label="Kind" data={PRODUCT_KINDS} {...b('kind')} />
        <TextF label="Label" {...b('label')} />
        {p.kind === 'metered' && <TextF label="Unit" placeholder="minute" {...b('unit')} />}
        {p.kind === 'asset' && <SelF label="Asset" data={Object.keys(ctx.assets || {})} {...b('asset')} />}
      </Row>
      {p.kind === 'metered' && <TagsF label="Consumers" data={['arcade', 'emulator']} {...b('consumers')} />}
      <Text size="sm" fw={500}>Entitlement</Text>
      <Row>
        <ExpiresF label="Expires" {...b('entitlement.expires')} />
        <BoolF label="Refund unused" {...b('entitlement.refund_unused')} />
        <BoolF label="One open game per person" {...b('entitlement.one_open_grant_per_person')} />
      </Row>
      {voucher && (
        <>
          <Text size="sm" fw={500}>Voucher</Text>
          <Row>
            <TextF label="Title" {...b('voucher.title')} />
            <ExpiresF label="Voucher expires" {...b('voucher.expires')} />
            <TextF label="Printer" {...b('voucher.printer')} />
          </Row>
        </>
      )}
    </Stack>
  );
}

/** One currency's price: from a source (× factor, per unit or package) or a fixed amount. */
function Price({ price, setPrice, path, currency, sources }) {
  const mode = price?.amount != null ? 'amount' : price?.source ? 'source' : price ? 'source' : 'none';
  const b = binder(price || {}, setPrice, path);
  const setMode = (m) => {
    if (!m || m === 'none') setPrice(undefined);
    else if (m === 'amount') setPrice({ amount: price?.amount ?? 1 });
    else setPrice({ source: price?.source ?? sources[0] });
  };
  return (
    <Group gap="xs" align="flex-end" wrap="wrap" data-price={currency}>
      <Text size="sm" w={60}>{currency}</Text>
      <SelF label="Priced" aria-label={`${currency} price`} value={mode} onChange={setMode} path={`${path}.mode`} allowDeselect={false} clearable={false}
        data={[{ value: 'none', label: 'Not sold' }, { value: 'source', label: 'From a rate' }, { value: 'amount', label: 'Fixed amount' }]} w={150} />
      {mode === 'source' && (
        <>
          <SelF label="Rate" data={sources} {...b('source')} w={180} />
          <NumF label="Factor" placeholder="1" {...b('factor')} w={100} />
          <SelF label="Per" data={['unit', 'package']} placeholder="unit" {...b('per')} w={120} />
        </>
      )}
      {mode === 'amount' && <NumF label="Amount" {...b('amount')} w={120} />}
    </Group>
  );
}

function Offer({ o, setO, path, ctx }) {
  const b = binder(o, setO, path);
  const currencies = [...new Set([...Object.keys(ctx.currencies || {}), ...Object.keys(o.price || {})])];
  const sources = Object.keys(ctx.price_sources || {});
  const policies = (ctx.policies || []).map((p) => p?.id).filter(Boolean);
  const setPrice = (cur) => (pr) => {
    const next = { ...(o.price || {}) };
    if (pr === undefined) delete next[cur]; else next[cur] = pr;
    setO({ ...o, price: Object.keys(next).length ? next : undefined });
  };
  return (
    <Stack gap="xs">
      <Row>
        <SelF label="Product" data={Object.keys(ctx.products || {})} {...b('product')} />
        <TextF label="Label" {...b('label')} />
        <TextF label="Blurb" {...b('blurb')} />
      </Row>
      <Row>
        <NumF label="Package minutes" min={0} {...b('package.minutes')} />
        <NumF label="Package uses" min={0} {...b('package.uses')} />
        <BoolF label="Hidden" {...b('hidden')} />
      </Row>
      <Text size="sm" fw={500}>Price</Text>
      {currencies.map((c) => <Price key={c} currency={c} price={o.price?.[c]} setPrice={setPrice(c)} path={`${path}.price.${c}`} sources={sources} />)}
      <MultiF label="Policies" data={policies} {...b('policies')} />
    </Stack>
  );
}

export default function StoreForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  return (
    <Stack gap="md">
      <Section title="Products">
        <MapRows newId="new-product" newItem={{ kind: 'unit', label: 'New product' }} addLabel="Add product" {...b('products')}>
          {(p, setP, path) => <Product p={p || {}} setP={setP} path={path} ctx={ctx} />}
        </MapRows>
      </Section>
      <Section title="Offers">
        <MapRows newId="new-offer" newItem={{ label: 'New offer', package: { uses: 1 } }} addLabel="Add offer" {...b('offers')}>
          {(o, setO, path) => <Offer o={o || {}} setO={setO} path={path} ctx={ctx} />}
        </MapRows>
      </Section>
    </Stack>
  );
}
