import crypto from 'crypto';
import jwt from 'jsonwebtoken';

export const ACCESS_TOKEN_TTL = process.env.JWT_ACCESS_TTL || '15m';
export const REFRESH_TOKEN_TTL = process.env.JWT_REFRESH_TTL || '7d';
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

const normalizeUserPayload = (userOrId) => {
  if (typeof userOrId === 'string' || !userOrId?._id) {
    return {
      id: String(userOrId),
      role: 'customer',
      tv: 0,
    };
  }
  return {
    id: String(userOrId._id),
    role: userOrId.role || 'customer',
    tv: userOrId.tokenVersion ?? 0,
  };
};

export const createAccessToken = (userOrId) => {
  const { id, role, tv } = normalizeUserPayload(userOrId);
  return jwt.sign(
    { id, role, tv, jti: crypto.randomUUID(), type: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_TTL },
  );
};

export const createRefreshToken = (userOrId, familyId = crypto.randomUUID()) => {
  const { id, role, tv } = normalizeUserPayload(userOrId);
  const jti = crypto.randomUUID();
  const token = jwt.sign(
    { id, role, tv, jti, familyId, type: 'refresh' },
    process.env.JWT_SECRET,
    { expiresIn: REFRESH_TOKEN_TTL },
  );
  return { token, jti, familyId, id, role, tv };
};

export const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  if (!decoded || typeof decoded !== 'object' || decoded.type !== 'access' || !decoded.id) {
    const err = new Error('Invalid access token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

export const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  if (
    !decoded ||
    typeof decoded !== 'object' ||
    decoded.type !== 'refresh' ||
    !decoded.id ||
    !decoded.jti ||
    !decoded.familyId
  ) {
    const err = new Error('Invalid refresh token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

export const createToken = createAccessToken;
