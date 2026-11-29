// tests/unit/suite/applications/nutribot/LogFoodFromUPC.test.mjs
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LogFoodFromUPC } from "../../../../../__app_modules/wellness/nutribot/server/application/usecases/LogFoodFromUPC.mjs";

describe('LogFoodFromUPC', () => {
  let useCase;
  let mockMessaging;
  let mockUpcGateway;
  let mockFoodLogStore;
  let savedLog;

  beforeEach(() => {
    savedLog = null;
    mockMessaging = {
      sendMessage: vi.fn().mockResolvedValue({ messageId: '100' }),
      sendPhoto: vi.fn().mockResolvedValue({ messageId: '101' }),
      updateMessage: vi.fn().mockResolvedValue({}),
      deleteMessage: vi.fn().mockResolvedValue({}),
    };
    mockUpcGateway = {
      lookup: vi.fn().mockResolvedValue({
        name: 'Test Product',
        brand: 'TestBrand',
        serving: { size: 100, unit: 'g' },
        nutrition: { calories: 200, protein: 10, carbs: 20, fat: 5 },
      }),
    };
    mockFoodLogStore = {
      save: vi.fn().mockImplementation((log) => {
        savedLog = log;
        return Promise.resolve();
      }),
    };

    useCase = new LogFoodFromUPC({
      messagingGateway: mockMessaging,
      upcGateway: mockUpcGateway,
      foodLogStore: mockFoodLogStore,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
  });

  describe('userId handling', () => {
    it('uses the passed userId parameter, not extracted from conversationId', async () => {
      await useCase.execute({
        userId: 'user_1',  // This is the resolved username
        conversationId: 'telegram:b6898194425_c575596036',
        upc: '012345678905',
        messageId: '50',
      });

      // The saved log should have userId='user_1', not 'c575596036'
      expect(savedLog).not.toBeNull();
      expect(savedLog.userId).toBe('user_1');
    });
  });
});
