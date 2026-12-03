import { verifyAccessToken } from '../utils/jwt.js';
import { getUserAuthState, isAccessTokenBlocked } from '../services/sessionStore.js';

const extractToken = (req) =>
  req.headers.token || req.headers.authorization?.replace(/^Bearer\s+/i, '');

const authUser = async (req, res, next) => {
  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({ success: false, message: 'Not Authorized. Login Again' });
  }

  try {
    const decoded = verifyAccessToken(token);

    if (await isAccessTokenBlocked(decoded.jti)) {
      return res.status(401).json({ success: false, message: 'Session revoked. Login Again' });
    }

    const authState = await getUserAuthState(decoded.id);
    if (authState?.missing || (authState && authState.tv !== (decoded.tv ?? 0))) {
      return res.status(401).json({ success: false, message: 'Session expired. Login Again' });
    }

    req.userId = decoded.id;
    req.userRole = decoded.role || 'customer';
    req.tokenJti = decoded.jti;
    req.tokenExp = decoded.exp;
    req.body = req.body || {};
    req.body.userId = decoded.id;

    return next();
  } catch (error) {
    const message = error.name === 'TokenExpiredError' ? 'jwt expired' : 'Not Authorized. Login Again';
    return res.status(401).json({ success: false, message });
  }
};

export const optionalAuth = async (req, _res, next) => {
  const token = extractToken(req);
  if (!token) return next();

  try {
    const decoded = verifyAccessToken(token);
    if (!(await isAccessTokenBlocked(decoded.jti))) {
      const authState = await getUserAuthState(decoded.id);
      if (!authState?.missing && (!authState || authState.tv === (decoded.tv ?? 0))) {
        req.userId = decoded.id;
        req.userRole = decoded.role || 'customer';
      }
    }
  } catch {
    // Ignore invalid/expired optional tokens
  }
  return next();
};

export default authUser;
