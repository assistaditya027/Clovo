import { verifyAccessToken } from '../utils/jwt.js';
import { getUserAuthState, isAccessTokenBlocked } from '../services/sessionStore.js';

const extractToken = (req) =>
  req.headers.token || req.headers.authorization?.replace(/^Bearer\s+/i, '');

export const isVerifiedAdmin = async (req) => {
  try {
    const token = extractToken(req);
    if (!token) return false;
    const decoded = verifyAccessToken(token);
    if (decoded.role !== 'admin') return false;
    if (await isAccessTokenBlocked(decoded.jti)) return false;

    const authState = await getUserAuthState(decoded.id);
    if (authState?.missing) return false;
    if (authState && (authState.role !== 'admin' || authState.tv !== (decoded.tv ?? 0))) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

const adminAuth = async (req, res, next) => {
  try {
    const token = extractToken(req);

    if (!token)
      return res.status(401).json({ success: false, message: 'Not authorised — please log in' });

    const decoded = verifyAccessToken(token);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorised — access denied' });
    }

    if (await isAccessTokenBlocked(decoded.jti)) {
      return res.status(401).json({ success: false, message: 'Session revoked — please log in again' });
    }

    const authState = await getUserAuthState(decoded.id);
    if (authState?.missing || (authState && (authState.role !== 'admin' || authState.tv !== (decoded.tv ?? 0)))) {
      return res.status(403).json({ success: false, message: 'Not authorised — access denied' });
    }

    req.userId = decoded.id;
    req.adminEmail = decoded.email || 'admin';
    req.tokenJti = decoded.jti;
    req.tokenExp = decoded.exp;

    return next();
  } catch (error) {
    const message =
      error.name === 'TokenExpiredError'
        ? 'Session expired — please log in again'
        : 'Not authorised — please log in';
    return res.status(401).json({ success: false, message });
  }
};

export default adminAuth;
