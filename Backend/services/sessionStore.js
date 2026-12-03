import crypto from 'crypto';
import mongoose from 'mongoose';
import { cacheStore } from '../config/cache.js';
import { REFRESH_TTL_SECONDS } from '../utils/jwt.js';
import userModel from '../models/userModel.js';

const OAUTH_CODE_TTL_SECONDS = 60;

export const saveRefreshSession = async ({ jti, familyId, userId, role, tv }) => {
  await cacheStore.setJson(
    `rt:${jti}`,
    { userId, familyId, role, tv, used: false },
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
 * If an already-used JTI is replayed, revokes the entire token family (theft detection).
 */
export const consumeRefreshSession = async (jti, familyId) => {
  if (await isRefreshFamilyRevoked(familyId)) {
    return { valid: false, reason: 'family_revoked' };
  }

  const key = `rt:${jti}`;
  const session = await cacheStore.getJson(key);
  if (!session) {
    return { valid: false, reason: 'not_found' };
  }

  if (session.used) {
    await revokeRefreshFamily(familyId);
    return { valid: false, reason: 'reuse_detected' };
  }

  // Mark old JTI as used (short grace/audit window) instead of silent delete so reuse is detected
  await cacheStore.setJson(key, { ...session, used: true }, REFRESH_TTL_SECONDS);
  return { valid: true, session };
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

