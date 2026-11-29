/**
 * Money: the currencies (precision, how they display, what they buy, how
 * they convert and cash out), the tranches (spend order, what a gift lands
 * as) and when the week closes. A currency's `types` (gem values) are kept
 * as they are.
 */
import { Stack, Text } from '@mantine/core';
import {
  MapRows, MultiF, NumF, OrderF, Row, Section, SelF, TagsF, TextF, binder,
} from './fields.jsx';
import { PRODUCT_KINDS, TRANCHES, WEEKDAYS } from './areas.js';

function Currency({ c, setC, path, id, ctx }) {
  const b = binder(c, setC, path);
  const others = Object.keys(ctx.currencies || {}).filter((x) => x !== id);
  const cashOut = c.cash_out;
  return (
    <Stack gap="xs">
      <Row>
        <NumF label="Precision (decimals)" min={0} max={9} allowDecimal={false} {...b('precision')} />
        <TextF label="Name" {...b('display.name')} />
        <TextF label="Icon" placeholder="coin-gold" {...b('display.icon')} />
        <SelF label="Child display rounding" data={['floor', 'round', 'ceil']} {...b('display.rounding')} />
      </Row>
      <Row>
        <MultiF label="Spendable on" data={PRODUCT_KINDS} {...b('spendable_on')} />
        <TagsF label="Minted by" data={['payout', 'prize', 'cash-in', 'refund', 'conversion', 'gem-settlement', 'interest', 'trade']} {...b('mint_by')} />
      </Row>
      <Text size="sm" fw={500}>Conversion</Text>
      <Row>
        <SelF label="Converts to" data={others} {...b('conversion.to')} />
        <SelF label="When" data={['week-close']} {...b('conversion.when')} />
        <SelF label="Rate" data={Object.keys(ctx.price_sources || {})} {...b('conversion.rate.source')} />
      </Row>
      <Text size="sm" fw={500}>Cash out</Text>
      <MultiF label="Tranches that can become real money (none: never cashes out)" data={TRANCHES}
        value={cashOut && typeof cashOut === 'object' ? cashOut.tranches : []} path={`${path}.cash_out`}
        onChange={(l) => setC({ ...c, cash_out: l && l.length ? { ...(typeof cashOut === 'object' ? cashOut : {}), tranches: l } : false })} />
      <TextF label="Expiry" placeholder="none" {...b('expiry')} />
    </Stack>
  );
}

export default function MoneyForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  return (
    <Stack gap="md">
      <Section title="Currencies">
        <MapRows newId="new-coin" newItem={{ precision: 0, display: { name: 'New coin' } }} addLabel="Add currency" {...b('currencies')}>
          {(c, setC, path, id) => <Currency c={c || {}} setC={setC} path={path} id={id} ctx={ctx} />}
        </MapRows>
      </Section>
      <Section title="Tranches">
        <OrderF label="Spend order (drawn first at the top)" data={TRANCHES} {...b('tranches.spend_order')} />
        <SelF label="A gift lands as" data={TRANCHES} {...b('tranches.transfer_lands_as')} />
      </Section>
      <Section title="Week close">
        <Row>
          <SelF label="Day" data={WEEKDAYS} {...b('week.closes.weekday')}
            value={value.week?.closes?.weekday == null ? undefined : String(value.week.closes.weekday)}
            onChange={(v) => b('week.closes.weekday').onChange(v == null ? undefined : Number(v))} />
          <NumF label="Hour (0–23)" min={0} max={23} allowDecimal={false} {...b('week.closes.hour')} />
        </Row>
      </Section>
    </Stack>
  );
}
