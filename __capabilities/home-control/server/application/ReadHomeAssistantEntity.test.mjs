import { describe, it, expect, vi } from 'vitest';
import { ReadHomeAssistantEntity } from './ReadHomeAssistantEntity.mjs';

describe('ReadHomeAssistantEntity', () => {
  it("answers the entity's state from the gateway", async () => {
    const getState = vi.fn().mockResolvedValue({ entityId: 'switch.a', state: 'off', attributes: {} });
    const useCase = new ReadHomeAssistantEntity({ haGateway: { getState } });
    await expect(useCase.execute({ entityId: 'switch.a' })).resolves.toEqual({ entityId: 'switch.a', state: 'off' });
    expect(getState).toHaveBeenCalledWith('switch.a');
  });

  it('answers state null for an unknown entity', async () => {
    const useCase = new ReadHomeAssistantEntity({ haGateway: { getState: async () => null } });
    await expect(useCase.execute({ entityId: 'switch.missing' })).resolves.toEqual({ entityId: 'switch.missing', state: null });
  });

  it.each(['../x', 'switch', '', undefined, 'Switch.A', 'switch.a/b'])('rejects %j as an entity id', async (entityId) => {
    const getState = vi.fn();
    const useCase = new ReadHomeAssistantEntity({ haGateway: { getState } });
    await expect(useCase.execute({ entityId })).rejects.toThrow(/entityId/);
    expect(getState).not.toHaveBeenCalled();
  });

  it('throws without a gateway that has getState', () => {
    expect(() => new ReadHomeAssistantEntity()).toThrow(/getState/);
    expect(() => new ReadHomeAssistantEntity({ haGateway: {} })).toThrow(/getState/);
  });
});
