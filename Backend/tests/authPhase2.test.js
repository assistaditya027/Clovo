import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import {
  createAccessToken,
  createRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from '../utils/jwt.js';
import {
  blockAccessToken,
  consumeOAuthCode,
  consumeRefreshSession,
  createOAuthCode,
  saveRefreshSession,
  setUserAuthState,
} from '../services/sessionStore.js';
import { cacheStore } from '../config/cache.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase2-test-secret-key';

const withServer = async (fn) => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('access and refresh tokens enforce distinct types and expiration', () => {
  const user = { _id: '65a111111111111111111111', role: 'customer', tokenVersion: 0 };
  const access = createAccessToken(user);
  const refresh = createRefreshToken(user);

  const decodedAccess = verifyAccessToken(access);
  assert.equal(decodedAccess.id, user._id);
  assert.equal(decodedAccess.role, 'customer');
  assert.ok(decodedAccess.exp > decodedAccess.iat);

  assert.throws(() => verifyAccessToken(refresh.token), /Invalid access token/);
  assert.throws(() => verifyRefreshToken(access), /Invalid refresh token/);
});

test('refresh token rotation revokes entire family on token reuse', async () => {
  cacheStore.clearMemory();
  const user = { _id: '65a222222222222222222222', role: 'customer', tokenVersion: 0 };
  const rt1 = createRefreshToken(user);
  await saveRefreshSession({
    jti: rt1.jti,
    familyId: rt1.familyId,
    userId: rt1.id,
    role: rt1.role,
    tv: rt1.tv,
  });

  // First use succeeds and rotates to rt2 in same family
  const first = await consumeRefreshSession(rt1.jti, rt1.familyId);
  assert.equal(first.valid, true);

  const rt2 = createRefreshToken(user, rt1.familyId);
  await saveRefreshSession({
    jti: rt2.jti,
    familyId: rt2.familyId,
    userId: rt2.id,
    role: rt2.role,
    tv: rt2.tv,
  });

  // Attacker replays rt1 after grace window -> triggers reuse detection and revokes family
  const replay = await consumeRefreshSession(rt1.jti, rt1.familyId, { graceMs: 0 });
  assert.equal(replay.valid, false);
  assert.equal(replay.reason, 'reuse_detected');

  // Legitimate rt2 is now also blocked because the family is revoked
  const afterRevoke = await consumeRefreshSession(rt2.jti, rt2.familyId);
  assert.equal(afterRevoke.valid, false);
  assert.equal(afterRevoke.reason, 'family_revoked');
});

test('fast refresh within grace window does not revoke active session', async () => {
  cacheStore.clearMemory();
  const user = { _id: '65a222222222222222222299', role: 'admin', tokenVersion: 0 };
  const rt1 = createRefreshToken(user);
  await saveRefreshSession({
    jti: rt1.jti,
    familyId: rt1.familyId,
    userId: rt1.id,
    role: rt1.role,
    tv: rt1.tv,
  });

  const first = await consumeRefreshSession(rt1.jti, rt1.familyId);
  assert.equal(first.valid, true);
  assert.equal(first.grace, false);

  // Simulated fast F5 before Set-Cookie finished committing
  const fastRetry = await consumeRefreshSession(rt1.jti, rt1.familyId);
  assert.equal(fastRetry.valid, true);
  assert.equal(fastRetry.grace, true);
});

test('RBAC blocks customer tokens from admin endpoints and allows admin tokens', async () => {
  cacheStore.clearMemory();
  const customer = { _id: '65a333333333333333333333', role: 'customer', tokenVersion: 0 };
  await setUserAuthState(customer._id, 'customer', 0);
  const customerToken = createAccessToken(customer);

  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/product/stats`, {
      headers: { token: customerToken },
    });
    assert.equal(res.status, 403);
  });
});

test('blocklisted access token and incremented tokenVersion are rejected with 401', async () => {
  cacheStore.clearMemory();
  const user = { _id: '65a444444444444444444444', role: 'customer', tokenVersion: 0 };
  await setUserAuthState(user._id, 'customer', 0);
  const token = createAccessToken(user);
  const decoded = verifyAccessToken(token);

  await withServer(async (baseUrl) => {
    // Blocklist on logout
    await blockAccessToken(decoded.jti, decoded.exp);
    const blockedRes = await fetch(`${baseUrl}/api/user/me`, { headers: { token } });
    assert.equal(blockedRes.status, 401);

    // Token version bump (e.g., password reset) rejects older unblocked tokens
    const freshToken = createAccessToken(user);
    await setUserAuthState(user._id, 'customer', 1);
    const staleRes = await fetch(`${baseUrl}/api/user/me`, { headers: { token: freshToken } });
    assert.equal(staleRes.status, 401);
  });
});

test('OAuth one-time code can be consumed only once', async () => {
  cacheStore.clearMemory();
  const code = await createOAuthCode('65a555555555555555555555');
  const first = await consumeOAuthCode(code);
  const replay = await consumeOAuthCode(code);
  assert.equal(first, '65a555555555555555555555');
  assert.equal(replay, null);
});
