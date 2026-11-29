/**
 * Plumbing: the reader's timeouts (`identity`), weekly statements, job
 * intervals, quotes and price rounding, when policies are checked, who the
 * parents are, the Bank's surfaces and the Admin's own confirm threshold.
 */
import { Stack } from '@mantine/core';
import {
  BoolF, CoinMapF, MsF, MultiF, NumF, Row, Section, SelF, TagsF, TextF, binder,
} from './fields.jsx';
import { CHECK_AT, PRICE_ROUNDING } from './areas.js';

// The job timers start with the backend (MarketJobs, the quote feed): a change waits for a restart.
const AFTER_RESTART = { note: 'applies after a restart' };

export default function PlumbingForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  const currencies = Object.keys(ctx.currencies || {});
  return (
    <Stack gap="md">
      <Section title="Reader (identity)">
        <Row>
          <MsF label="A touch request lasts" unit="s" {...b('identity.intent_ttl_ms')} />
          <MsF label="Bank closes after idle" unit="s" {...b('identity.private_idle_ms')} />
          <MsF label="Pairing window" unit="s" {...b('identity.pairing_window_ms')} />
          <SelF label="Remote start confirm" data={['code']} {...b('identity.remote_start_confirm')} />
        </Row>
      </Section>
      <Section title="Statements">
        <Row>
          <TextF label="Printer" {...b('statements.printer')} />
          <BoolF label="Print every child's week at the close" {...b('statements.print_at_week_close')} />
        </Row>
      </Section>
      <Section title="Jobs">
        <Row>
          <MsF label="Sweep every" unit="s" {...b('jobs.sweep_every_ms')} {...AFTER_RESTART} />
          <MsF label="Integrity check every" unit="min" {...b('jobs.integrity_every_ms')} {...AFTER_RESTART} />
          <MsF label="Poll feeds every" unit="min" {...b('jobs.feed_poll_every_ms')} {...AFTER_RESTART} />
          <NumF label="Reserve funding day (of month)" min={1} max={28} allowDecimal={false} {...b('jobs.reserve_funding_day')} />
        </Row>
      </Section>
      <Section title="Prices and policies">
        <Row>
          <MsF label="A quote holds for" unit="s" {...b('quote_ttl_ms')} />
          <SelF label="Price rounding" data={PRICE_ROUNDING} {...b('price_rounding')} />
          <MultiF label="Check policies at" data={CHECK_AT} {...b('policy_check_at')} />
        </Row>
      </Section>
      <Section title="People and surfaces">
        <TagsF label="Parents (empty: the fitness admins)" {...b('parents')} />
        <Row>
          <TagsF label="Bank devices" {...b('surfaces.bank_devices')} />
          <TextF label="Reader location" placeholder="garage" {...b('surfaces.reader_location')} />
        </Row>
      </Section>
      <Section title="Admin">
        <CoinMapF label="Corrections over this per child need a second confirm" currencies={currencies} {...b('admin.confirm_over')} />
      </Section>
    </Stack>
  );
}
