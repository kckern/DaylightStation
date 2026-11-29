// tests/unit/suite/api/auth.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { createAuthRouter } from '#api/v1/routers/auth.mjs';

describe('Auth Router', () => {
  it('creates a router with required dependencies', () => {
    const mockAuthService = {
      needsSetup: vi.fn(),
      setup: vi.fn(),
      login: vi.fn(),
      generateInvite: vi.fn(),
      resolveInviteToken: vi.fn(),
      acceptInvite: vi.fn(),
      getAuthConfig: vi.fn()
    };

    const router = createAuthRouter({
      authService: mockAuthService,
      jwtSecret: 'test-secret',
      jwtConfig: { issuer: 'daylight-station', expiry: '10y', algorithm: 'HS256' },
      authPublicContext: { get: vi.fn() },
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
    });

    expect(router).toBeDefined();
    expect(typeof router.get).toBe('function');
    expect(typeof router.post).toBe('function');
  });
});

describe('POST /auth/token with a session store', () => {
  it('returns the session token (carrying the sid) in the body, not a bare token', async () => {
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const jwt = (await import('jsonwebtoken')).default;
    const user = { username: 'kckern', householdId: 'default', roles: [] };
    const router = createAuthRouter({
      authService: { needsSetup: vi.fn(), login: vi.fn(async () => user), getAuthConfig: vi.fn() },
      jwtSecret: 'test-secret',
      jwtConfig: { issuer: 'daylight-station', expiry: '10y', algorithm: 'HS256' },
      authPublicContext: { get: vi.fn() },
      sessionStore: { create: vi.fn(() => ({ id: 'sid-1' })), revoke: vi.fn(), list: vi.fn(() => []) },
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
    });
    const app = express().use(express.json()).use('/auth', router);
    const res = await request(app).post('/auth/token').send({ username: 'kckern', password: 'pw' });
    expect(res.status).toBe(200);
    // The browser stores this and sends it as a Bearer header, which wins over the cookie.
    expect(jwt.decode(res.body.token).sid).toBe('sid-1');
    expect(res.headers['set-cookie'][0]).toContain(encodeURIComponent(res.body.token));
  });
});
