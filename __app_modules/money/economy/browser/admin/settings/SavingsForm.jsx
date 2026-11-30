/**
 * Savings: term deposits (`deposit_offers`), the assets a child can invest
 * in (`assets`) and the limits on investing (`investing`).
 */
import { Stack } from '@mantine/core';
import {
  BoolF, MapRows, MsF, NumF, Row, Section, SelF, TextF, binder,
} from './fields.jsx';

const PERIODS = ['day', 'week', 'month', 'year'];

function Deposit({ d, setD, path, ctx }) {
  const b = binder(d, setD, path);
  const mode = d.early_withdrawal?.mode;
  return (
    <Stack gap="xs">
      <Row>
        <TextF label="Label" {...b('label')} />
        <SelF label="Currency" data={Object.keys(ctx.currencies || {})} {...b('currency')} />
        <TextF label="Term" placeholder="4w" {...b('term')} />
      </Row>
      <Row>
        <SelF label="Rate" data={Object.keys(ctx.price_sources || {})} {...b('rate.source')} />
        <SelF label="Rate per" data={PERIODS} {...b('rate.period')} />
        <SelF label="Interest every" data={PERIODS} {...b('accrual.every')} />
        <BoolF label="Compound" {...b('accrual.compound')} />
      </Row>
      <Row>
        <NumF label="Smallest deposit" min={0} {...b('amount.min')} />
        <NumF label="Largest deposit" min={0} {...b('amount.max')} />
        <TextF label="At maturity" placeholder="return-to-wallet" {...b('at_maturity')} />
      </Row>
      <Row>
        <SelF label="Early withdrawal" data={[{ value: 'forbidden', label: 'Not allowed' }, { value: 'penalty', label: 'With a penalty' }]} {...b('early_withdrawal.mode')} />
        {mode === 'penalty' && <SelF label="Forfeit" data={[{ value: 'interest', label: 'The interest' }, { value: 'percent', label: 'A percent' }]} {...b('early_withdrawal.forfeit')} />}
        {mode === 'penalty' && d.early_withdrawal?.forfeit === 'percent' && <NumF label="Percent" min={0} max={100} {...b('early_withdrawal.percent')} />}
      </Row>
    </Stack>
  );
}

function Asset({ a, setA, path, ctx }) {
  const b = binder(a, setA, path);
  return (
    <Row>
      <TextF label="Name" {...b('name')} />
      <TextF label="Blurb" multiline {...b('blurb')} />
      <TextF label="Group" placeholder="heading on the Invest screen" {...b('group')} />
      <SelF label="Price source" data={Object.keys(ctx.price_sources || {})} {...b('source')} />
      <SelF label="Currency" data={Object.keys(ctx.currencies || {})} {...b('currency')} />
      <SelF label="Trades" data={[{ value: 'market', label: 'Market hours only' }]} placeholder="any time" {...b('hours')} />
    </Row>
  );
}

export default function SavingsForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  return (
    <Stack gap="md">
      <Section title="Term deposits">
        <MapRows newId="new-deposit" newItem={{ label: 'New savings', term: '4w' }} addLabel="Add deposit offer" {...b('deposit_offers')}>
          {(d, setD, path) => <Deposit d={d || {}} setD={setD} path={path} ctx={ctx} />}
        </MapRows>
      </Section>
      <Section title="Assets">
        <MapRows newId="new-asset" newItem={{ name: 'New asset' }} addLabel="Add asset" {...b('assets')}>
          {(a, setA, path) => <Asset a={a || {}} setA={setA} path={path} ctx={ctx} />}
        </MapRows>
      </Section>
      <Section title="Investing">
        <Row>
          <BoolF label="Enabled" {...b('investing.enabled')} />
          <BoolF label="Long only" {...b('investing.long_only')} />
          <BoolF label="Fresh quote required" {...b('investing.require_fresh_quote')} />
        </Row>
        <Row>
          <NumF label="Share of balance, at most (%)" min={0} max={100} {...b('investing.max_percent_of_balance')} />
          <NumF label="Per asset, at most" min={0} {...b('investing.max_per_asset')} />
          <NumF label="Minted gains per year, at most" min={0} {...b('investing.mint_gains_cap_per_year')} />
        </Row>
        <Row>
          <TextF label="Shortest hold" placeholder="3d" {...b('investing.min_hold')} />
          <MsF label="Shortest hold (fallback)" unit="d" {...b('investing.min_hold_ms')} />
          <SelF label="Gains paid from" data={['reserve']} {...b('investing.gains_funding')} />
        </Row>
      </Section>
    </Stack>
  );
}
