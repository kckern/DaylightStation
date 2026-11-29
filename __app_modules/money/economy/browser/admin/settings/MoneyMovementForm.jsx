/**
 * Money movement: gifts between children (`transfers`), shared pools,
 * recording real cash in (`cash_in`), cash-out certificates (`cash_out`,
 * `certificate`), the reserve that backs them, and the scanners that pay a
 * certificate out (`redemption`).
 */
import { Stack } from '@mantine/core';
import {
  BoolF, CoinMapF, MsF, MultiF, NumF, Row, Section, SelF, TagsF, TextF, binder,
} from './fields.jsx';
import { SPEND_RULES, TRANCHES } from './areas.js';

export default function MoneyMovementForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  const currencies = Object.keys(ctx.currencies || {});
  const sources = Object.keys(ctx.price_sources || {});
  return (
    <Stack gap="md">
      <Section title="Gifts (transfers)">
        <Row>
          <BoolF label="Enabled" {...b('transfers.enabled')} />
          <MultiF label="Currencies" data={currencies} {...b('transfers.currencies')} />
          <SelF label="Lands as" data={TRANCHES} {...b('transfers.lands_as_tranche')} />
        </Row>
        <CoinMapF label="Per gift, at most" currencies={currencies} {...b('transfers.limits.per_transfer')} />
        <CoinMapF label="Sent per day, at most" currencies={currencies} {...b('transfers.limits.per_day_sent')} />
        <CoinMapF label="Sent per week, at most" currencies={currencies} {...b('transfers.limits.per_week_sent')} />
        <CoinMapF label="Received per week, at most" currencies={currencies} {...b('transfers.limits.per_week_received')} />
        <CoinMapF label="A grown-up approves gifts over" currencies={currencies} {...b('transfers.parent_approval_over')} />
      </Section>

      <Section title="Pools">
        <Row>
          <BoolF label="Enabled" {...b('pools.enabled')} />
          <NumF label="Open pools per child" min={0} allowDecimal={false} {...b('pools.max_active_per_person')} />
          <TextF label="Share of balance, at most" placeholder="50%" {...b('pools.max_share_of_balance')} />
        </Row>
        <Row>
          <MultiF label="Spend rules allowed" data={SPEND_RULES} {...b('pools.spend_rules')} />
          <SelF label="Default spend rule" data={SPEND_RULES} {...b('pools.default_spend_rule')} />
          <TextF label="Longest deadline" placeholder="8w" {...b('pools.deadline_max')} />
        </Row>
      </Section>

      <Section title="Cash in">
        <Row>
          <BoolF label="Enabled" {...b('cash_in.enabled')} />
          <SelF label="Currency" data={currencies} {...b('cash_in.currency')} />
          <SelF label="Rate (coins per dollar)" data={sources} {...b('cash_in.rate.source')} />
          <SelF label="Lands as" data={TRANCHES} {...b('cash_in.tranche')} />
        </Row>
      </Section>

      <Section title="Cash out">
        <Row>
          <BoolF label="Enabled" {...b('cash_out.enabled')} />
          <SelF label="Currency" data={currencies} {...b('cash_out.currency')} />
          <SelF label="Rate (dollars per coin)" data={sources} {...b('cash_out.rate.source')} />
          <MultiF label="From tranches" data={TRANCHES} {...b('cash_out.tranches')} />
        </Row>
        <Row>
          <NumF label="Smallest ($)" min={0} decimalScale={2} {...b('cash_out.min_usd')} />
          <NumF label="Per week, at most ($)" min={0} decimalScale={2} {...b('cash_out.max_per_week_usd')} />
          <NumF label="A grown-up approves over ($)" min={0} decimalScale={2} {...b('cash_out.parent_preapproval_over_usd')} />
        </Row>
        <Row>
          <TextF label="Certificate printer" {...b('cash_out.certificate.printer')} />
          <TextF label="Certificate expires" placeholder="60d" {...b('cash_out.certificate.expires')} />
          <SelF label="On expiry" data={['refund']} {...b('cash_out.certificate.on_expire')} />
        </Row>
      </Section>

      <Section title="Certificates (fallback)">
        <Row>
          <MsF label="Expire after" unit="d" {...b('certificate.expires_ms')} />
          <SelF label="On expiry" data={['refund']} {...b('certificate.on_expire')} />
        </Row>
        <TagsF label="Scanners that pay a certificate out" {...b('redemption.scanners')} />
      </Section>

      <Section title="Reserve">
        <Row>
          <NumF label="Funding per month ($)" min={0} decimalScale={2} {...b('reserve.funding.usd_per_month')} />
          <NumF label="Interest share" min={0} max={1} step={0.05} decimalScale={3} {...b('reserve.interest_share')} />
          <NumF label="Warn below ($)" min={0} decimalScale={2} {...b('reserve.floors.warn_below_usd')} />
        </Row>
        <CoinMapF label="Coins per dollar of funding" currencies={currencies} {...b('reserve.funding.coins_per_usd')} />
      </Section>
    </Stack>
  );
}
