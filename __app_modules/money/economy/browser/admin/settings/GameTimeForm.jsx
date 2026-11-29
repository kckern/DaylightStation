/**
 * Game time: how metered play burns and warns (`metered`), what happens with
 * two or more players (`multiplayer`), the arcade's product and unpaid play
 * (`arcade`), and the defaults every entitlement starts from (`entitlement`).
 */
import { Stack } from '@mantine/core';
import {
  BoolF, ExpiresF, ListRows, MsF, NumF, Row, Section, SelF, TextF, binder,
} from './fields.jsx';
import { BILLING, ON_EXHAUSTED } from './areas.js';

export default function GameTimeForm({ value, onChange, ctx }) {
  const b = binder(value, onChange);
  const coop = value.multiplayer?.coop_rate;
  return (
    <Stack gap="md">
      <Section title="Metered play">
        <ListRows label="Warnings" compact addLabel="Add warning" newItem={{ remaining_ms: 120000, say: '' }} {...b('metered.warnings')}>
          {(w, setW, path) => {
            const wb = binder(w || {}, setW, path);
            return (
              <Row>
                <MsF label="With time left" unit="min" {...wb('remaining_ms')} />
                <TextF label="Spoken" {...wb('say')} />
              </Row>
            );
          }}
        </ListRows>
        <Row>
          <MsF label="Settle step" unit="s" {...b('metered.settle_step_ms')} />
          <MsF label="Blind grace" unit="s" {...b('metered.blind_grace_ms')} />
        </Row>
        <Row>
          <BoolF label="Keep the game open when a stop fails" {...b('metered.stop_failure.keep_open')} />
          <SelF label="Overrun billing" data={['bill-observed']} {...b('metered.stop_failure.overrun_policy')} />
        </Row>
      </Section>

      <Section title="Multiplayer">
        <Row>
          <SelF label="Billing" data={BILLING} {...b('multiplayer.billing')} />
          <SelF label="When one runs out" data={ON_EXHAUSTED} {...b('multiplayer.on_exhausted')} />
        </Row>
        <Row>
          <NumF label="Co-op factor" min={0} max={1} step={0.05} decimalScale={3} {...b('multiplayer.coop_rate.factor')} />
          <NumF label="Co-op from (players)" min={2} allowDecimal={false} {...b('multiplayer.coop_rate.min_players')}
            disabled={coop == null} />
        </Row>
      </Section>

      <Section title="Arcade">
        <Row>
          <SelF label="Product" data={Object.keys(ctx.products || {})} {...b('arcade.product')} />
          <SelF label="Unpaid play" data={[{ value: 'stop', label: 'Stop the game' }, { value: 'allow', label: 'Allow' }]} {...b('arcade.unpaid')} />
        </Row>
      </Section>

      <Section title="Entitlement defaults">
        <Row>
          <ExpiresF label="Expires" {...b('entitlement.expires')} />
          <BoolF label="Refund unused" {...b('entitlement.refund_unused')} />
          <BoolF label="One open game per person" {...b('entitlement.one_open_grant_per_person')} />
        </Row>
      </Section>
    </Stack>
  );
}
