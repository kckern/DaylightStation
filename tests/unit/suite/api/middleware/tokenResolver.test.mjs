// tests/unit/suite/api/middleware/tokenResolver.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { tokenResolver } from '#api/middleware/tokenResolver.mjs';
import { signToken } from '#system/auth/jwt.mjs';

// Runs an Express-style middleware and resolves once it calls next().
// A middleware that never calls next() leaves the promise pending, so the
// test times out and fails, the same verdict the old `done` callback gave.
function callNext(middleware, req, res) {
  return new Promise((resolve, reject) => {
    try { middleware(req, res, resolve); } catch (err) { reject(err); }
  });
}

const SECRET = 'a'.repeat(128);
const JWT_CONFIG = { issuer: 'daylight-station', algorithm: 'HS256' };

function mockReq(authHeader = null, existingRoles = []) {
  return {
    headers: authHeader ? { authorization: authHeader } : {},
    roles: [...existingRoles]
  };
}
function mockRes() { return {}; }

describe('tokenResolver', () => {
  it('merges token roles into existing roles', async () => {
    const token = signToken(
      { sub: 'user_1', hid: 'default', roles: ['parent'] },
      SECRET, { issuer: JWT_CONFIG.issuer, expiresIn: '10y', algorithm: JWT_CONFIG.algorithm }
    );
    const middleware = tokenResolver({ jwtSecret: SECRET, jwtConfig: JWT_CONFIG });
    const req = mockReq(`Bearer ${token}`, ['kiosk']);
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(expect.arrayContaining(['kiosk', 'parent']));
    expect(req.user).toEqual({ sub: 'user_1', hid: 'default', sid: null, roles: ['parent'] });
  });

  it('no-ops when no authorization header present', async () => {
    const middleware = tokenResolver({ jwtSecret: SECRET, jwtConfig: JWT_CONFIG });
    const req = mockReq(null, ['kiosk']);
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['kiosk']);
    expect(req.user).toBeUndefined();
  });

  it('no-ops when token is invalid', async () => {
    const middleware = tokenResolver({ jwtSecret: SECRET, jwtConfig: JWT_CONFIG });
    const req = mockReq('Bearer invalid.token.here', ['kiosk']);
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['kiosk']);
    expect(req.user).toBeUndefined();
  });

  it('deduplicates merged roles', async () => {
    const token = signToken(
      { sub: 'user_1', hid: 'default', roles: ['kiosk', 'parent'] },
      SECRET, { issuer: JWT_CONFIG.issuer, expiresIn: '10y', algorithm: JWT_CONFIG.algorithm }
    );
    const middleware = tokenResolver({ jwtSecret: SECRET, jwtConfig: JWT_CONFIG });
    const req = mockReq(`Bearer ${token}`, ['kiosk']);
    await callNext(middleware, req, mockRes());
    expect(req.roles.filter(r => r === 'kiosk')).toHaveLength(1);
  });
});
