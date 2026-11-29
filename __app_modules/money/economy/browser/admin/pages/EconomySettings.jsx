/**
 * Economy Admin: Settings. One tab per area of the market config
 * (/admin/economy/settings/:area), each a structured form over a validated
 * draft (AreaForm: preview, save, history, rollback), plus Earning — the earn
 * rules and the what-if. The market's `mode` is not here: going live is the
 * rollout runbook's step.
 */
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Stack, Tabs, Title } from '@mantine/core';
import { usePageLogger } from '../components.jsx';
import { AREAS, areaById } from '../settings/areas.js';
import AreaForm from '../settings/AreaForm.jsx';
import MoneyForm from '../settings/MoneyForm.jsx';
import RatesForm from '../settings/RatesForm.jsx';
import StoreForm from '../settings/StoreForm.jsx';
import RulesForm from '../settings/RulesForm.jsx';
import GameTimeForm from '../settings/GameTimeForm.jsx';
import MoneyMovementForm from '../settings/MoneyMovementForm.jsx';
import SavingsForm from '../settings/SavingsForm.jsx';
import PlumbingForm from '../settings/PlumbingForm.jsx';
import EarnRulesForm from '../settings/EarnRulesForm.jsx';

const FORMS = {
  money: MoneyForm,
  rates: RatesForm,
  store: StoreForm,
  rules: RulesForm,
  'game-time': GameTimeForm,
  'money-movement': MoneyMovementForm,
  savings: SavingsForm,
  plumbing: PlumbingForm,
};

export default function EconomySettings() {
  const logger = usePageLogger('settings');
  const { area: param } = useParams();
  const navigate = useNavigate();
  const area = areaById(param) ? param : AREAS[0].id;
  const current = areaById(area);

  useEffect(() => { logger.info('economy.admin.settings.tab', { area, requested: param || null }); }, [logger, area, param]);

  return (
    <Stack gap="md" className="economy-admin economy-admin-settings-page">
      <Title order={2}>Settings</Title>
      <Tabs value={area} onChange={(v) => v && navigate(`/admin/economy/settings/${v}`)} keepMounted={false}>
        <Tabs.List>
          {AREAS.map((a) => <Tabs.Tab key={a.id} value={a.id}>{a.label}</Tabs.Tab>)}
        </Tabs.List>
        {AREAS.map((a) => (
          <Tabs.Panel key={a.id} value={a.id} pt="md">
            {a.id === current.id && (a.id === 'earning'
              ? <EarnRulesForm />
              : <AreaForm area={a.id} title={a.label} keys={a.keys} Form={FORMS[a.id]} />)}
          </Tabs.Panel>
        ))}
      </Tabs>
    </Stack>
  );
}
