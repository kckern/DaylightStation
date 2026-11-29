import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SelectScaleDensity } from "../../../../../__app_modules/wellness/nutribot/server/application/usecases/SelectScaleDensity.mjs";
import { normalizeScaleNutribotConfig } from '../../../../../__app_modules/wellness/health/server/scale-config.mjs';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function makeLog(grams) {
  return { id: 'log1', userId: 'kckern', status: 'pending',
    items: [{ label: 'Unknown', grams, calories: 0, unit: 'g' }],
    metadata: { source: 'scale' },
    with(updates) { return { ...this, ...updates, with: this.with }; } };
}

describe('SelectScaleDensity', () => {
  let messaging, foodLogStore, stateStore, useCase, savedLog, receipts;
  beforeEach(() => {
    messaging = { updateMessage: vi.fn().mockResolvedValue({}) };
    savedLog = null;
    foodLogStore = {
      findByUuid: vi.fn().mockResolvedValue(makeLog(240)),
      save: vi.fn().mockImplementation((l) => { savedLog = l; return Promise.resolve(); }),
    };
    stateStore = { clear: vi.fn().mockResolvedValue({}) };
    receipts = { refresh: vi.fn().mockResolvedValue({}) };
    useCase = new SelectScaleDensity({
      receipts: () => receipts,
      messagingGateway: messaging, foodLogStore, conversationStateStore: stateStore,
      scaleConfig: normalizeScaleNutribotConfig({}), logger,
    });
  });

  it('computes calories = grams × kcal/g[level] and shows confirm buttons', async () => {
    const res = await useCase.execute({
      userId: 'kckern', conversationId: 'telegram:b1_c2', logUuid: 'log1',
      level: 4, messageId: '900', responseContext: messaging, // 1.4 kcal/g
    });
    expect(res.calories).toBe(336); // 240 × 1.4
    expect(savedLog.items[0].calories).toBe(336);
    expect(savedLog.items[0].label).toBe('Mixed');
    expect(stateStore.clear).toHaveBeenCalledWith('telegram:b1_c2');
    expect(receipts.refresh).toHaveBeenCalledWith('kckern', 'log1', { ready: true });
    expect(messaging.updateMessage).not.toHaveBeenCalled();
  });
});
