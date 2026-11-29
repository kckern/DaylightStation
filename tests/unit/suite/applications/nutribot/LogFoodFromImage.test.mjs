// tests/unit/suite/applications/nutribot/LogFoodFromImage.test.mjs
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LogFoodFromImage } from "../../../../../__app_modules/wellness/nutribot/server/application/usecases/LogFoodFromImage.mjs";

describe('LogFoodFromImage', () => {
  let useCase;
  let mockMessaging;
  let mockAI;
  let mockFoodLogStore;
  let mockConversationStateStore;
  let receipts;

  beforeEach(() => {
    mockMessaging = {
      sendMessage: vi.fn().mockResolvedValue({ messageId: '100' }),
      sendPhoto: vi.fn().mockResolvedValue({ messageId: '200' }),
      updateMessage: vi.fn().mockResolvedValue({}),
      deleteMessage: vi.fn().mockResolvedValue({}),
      getFileUrl: vi.fn(),
    };

    mockAI = {
      chatWithImage: vi.fn().mockResolvedValue(JSON.stringify({
        items: [{
          name: 'Chicken Breast',
          icon: 'chicken',
          noom_color: 'green',
          quantity: 1,
          unit: 'piece',
          grams: 150,
          calories: 230,
          protein: 43,
          carbs: 0,
          fat: 5,
          fiber: 0,
          sugar: 0,
          sodium: 70,
          cholesterol: 100,
        }],
      })),
    };

    mockFoodLogStore = {
      save: vi.fn().mockResolvedValue({}),
    };

    mockConversationStateStore = {
      get: vi.fn().mockResolvedValue(null),
      clear: vi.fn().mockResolvedValue({}),
    };

    receipts = { bind: vi.fn().mockResolvedValue({}) };
    useCase = new LogFoodFromImage({
      receipts: () => receipts,
      messagingGateway: mockMessaging,
      aiGateway: mockAI,
      foodLogStore: mockFoodLogStore,
      conversationStateStore: mockConversationStateStore,
      imageDownloader: { download: vi.fn().mockResolvedValue(Buffer.from('image')) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
  });

  describe('photo-first status', () => {
    it('sends photo with analyzing caption as the status message', async () => {
      await useCase.execute({
        userId: 'user_1',
        conversationId: 'telegram:bot_chat',
        imageData: { url: 'https://example.com/food.jpg' },
        responseContext: mockMessaging,
      });

      // Should send photo with status caption (not a text message)
      expect(mockMessaging.sendPhoto).toHaveBeenCalledWith(
        expect.anything(), // photo source (URL or buffer)
        expect.stringContaining('Analyzing'),
        expect.any(Object)
      );
    });

    it('updates photo caption in-place on success instead of delete+resend', async () => {
      await useCase.execute({
        userId: 'user_1',
        conversationId: 'telegram:bot_chat',
        imageData: { url: 'https://example.com/food.jpg' },
        responseContext: mockMessaging,
      });

      // sendPhoto called once (for status), NOT twice
      expect(mockMessaging.sendPhoto).toHaveBeenCalledTimes(1);

      expect(receipts.bind).toHaveBeenCalledWith('user_1', expect.any(String), {
        conversationId: 'telegram:bot_chat', messageId: '200', caption: true,
      });
      expect(mockMessaging.updateMessage).not.toHaveBeenCalled();

      // Status message should NOT be deleted (photo stays)
      expect(mockMessaging.deleteMessage).not.toHaveBeenCalled();
    });

    it('updates photo caption with error on failure (no food detected)', async () => {
      mockAI.chatWithImage = vi.fn().mockResolvedValue('No food visible in this image.');

      await useCase.execute({
        userId: 'user_1',
        conversationId: 'telegram:bot_chat',
        imageData: { url: 'https://example.com/food.jpg' },
        responseContext: mockMessaging,
      });

      // Photo was sent with status caption
      expect(mockMessaging.sendPhoto).toHaveBeenCalledTimes(1);

      // Caption updated with error message (not text update)
      expect(mockMessaging.updateMessage).toHaveBeenCalledWith(
        '200',
        expect.objectContaining({
          caption: expect.stringContaining("couldn't identify"),
        })
      );

      // No text message sent
      expect(mockMessaging.sendMessage).not.toHaveBeenCalled();
    });
  });
});
