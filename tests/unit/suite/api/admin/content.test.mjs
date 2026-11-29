// tests/unit/suite/api/admin/content.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { createAdminContentRouter } from "../../../../../__capabilities/content-catalog/server/api/admin/content.mjs";

describe('Admin Content Router', () => {
  it('should create a router with required dependencies', () => {
    const mockConfig = {
      userDataService: { getHouseholdPath: vi.fn(() => '/data/household') },
      householdContext: { resolve: vi.fn(() => 'default') },
      listManagementService: {},
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
    };

    const router = createAdminContentRouter(mockConfig);
    expect(router).toBeDefined();
    expect(typeof router.get).toBe('function');
    expect(typeof router.post).toBe('function');
    expect(typeof router.put).toBe('function');
    expect(typeof router.delete).toBe('function');
  });

  it('should create a router with default logger if not provided', () => {
    const mockConfig = {
      userDataService: { getHouseholdPath: vi.fn(() => '/data/household') },
      householdContext: { resolve: vi.fn(() => 'default') },
      listManagementService: {},
    };

    const router = createAdminContentRouter(mockConfig);
    expect(router).toBeDefined();
  });
});
