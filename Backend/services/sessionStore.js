import crypto from 'crypto';
import mongoose from 'mongoose';
import { cacheStore } from '../config/cache.js';
import { REFRESH_TTL_SECONDS } from '../utils/jwt.js';
import userModel from '../models/userModel.js';

const OAUTH_CODE_TTL_SECONDS = 60;
const DEFAULT_REFRESH_GRACE_MS = Number(process.env.REFRESH_REUSE_GRACE_MS ?? 10000);

export const saveRefreshSession = async ({ jti, familyId, userId, role, tv }) => {
  await cacheStore.setJson(
    `rt:${jti}`,
    { userId, familyId, role, tv, used: false, usedAt: 0, graceCount: 0 },
    REFRESH_TTL_SECONDS,
  );
};

export const revokeRefreshFamily = async (familyId) => {
  await cacheStore.set(`rt_family_revoked:${familyId}`, '1', REFRESH_TTL_SECONDS);
};

export const isRefreshFamilyRevoked = async (familyId) => {
  return Boolean(await cacheStore.get(`rt_family_revoked:${familyId}`));
};

/**
 * Validates and consumes a refresh token JTI for rotation.
 * Allows a short concurrent/fast-F5 grace window (default 10s, max 2 retries)
 * so aborted browser reloads don't log users out, while later replay revokes the family.
 */
export const consumeRefreshSession = async (
  jti,
  familyId,
  { graceMs = DEFAULT_REFRESH_GRACE_MS } = {},
) => {
  if (await isRefreshFamilyRevoked(familyId)) {
    return { valid: false, reason: 'family_revoked' };
  }

  const key = `rt:${jti}`;
  const session = await cacheStore.getJson(key);
  if (!session) {
    return { valid: false, reason: 'not_found' };
  }

  if (session.used) {
    const withinGrace =
      graceMs > 0 &&
      session.usedAt > 0 &&
      Date.now() - session.usedAt < graceMs &&
      (session.graceCount || 0) < 2;

    if (withinGrace) {
      await cacheStore.setJson(
        key,
        { ...session, graceCount: (session.graceCount || 0) + 1 },
        REFRESH_TTL_SECONDS,
      );
      return { valid: true, session, grace: true };
    }

    await revokeRefreshFamily(familyId);
    return { valid: false, reason: 'reuse_detected' };
  }

  await cacheStore.setJson(
    key,
    { ...session, used: true, usedAt: Date.now(), graceCount: 0 },
    REFRESH_TTL_SECONDS,
  );
  return { valid: true, session, grace: false };
};

export const blockAccessToken = async (jti, expEpochSeconds) => {
  if (!jti) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = Math.max(1, (expEpochSeconds || nowSec + 900) - nowSec);
  await cacheStore.set(`at_blocked:${jti}`, '1', ttl);
};

export const isAccessTokenBlocked = async (jti) => {
  if (!jti) return false;
  return Boolean(await cacheStore.get(`at_blocked:${jti}`));
};

export const createOAuthCode = async (userId) => {
  const code = crypto.randomBytes(24).toString('hex');
  await cacheStore.setJson(`oauth_code:${code}`, { userId: String(userId) }, OAUTH_CODE_TTL_SECONDS);
  return code;
};

export const consumeOAuthCode = async (code) => {
  if (typeof code !== 'string' || !code.trim()) return null;
  const key = `oauth_code:${code.trim()}`;
  const data = await cacheStore.getJson(key);
  if (!data) return null;
  await cacheStore.del(key);
  return data.userId;
};

export const getUserAuthState = async (userId) => {
  const key = `user_auth:${userId}`;
  const cached = await cacheStore.getJson(key);
  if (cached) return cached;

  if (mongoose.connection.readyState !== 1) {
    return null;
  }

  const user = await userModel.findById(userId).select('role tokenVersion').lean();
  if (!user) return { missing: true };

  const state = { role: user.role || 'customer', tv: user.tokenVersion ?? 0 };
  await cacheStore.setJson(key, state, 900);
  return state;
};

export const setUserAuthState = async (userId, role, tv) => {
  await cacheStore.setJson(`user_auth:${userId}`, { role: role || 'customer', tv: tv ?? 0 }, 900);
};

export const invalidateUserAuthState = async (userId) => {
  await cacheStore.del(`user_auth:${userId}`);
};

