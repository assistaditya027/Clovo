import express from 'express';
import passport from 'passport';
import {
  registerUser,
  loginUser,
  adminLogin,
  refreshUserSession,
  refreshAdminSession,
  logoutUser,
  logoutAdmin,
  exchangeOAuthCode,
  getProfile,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
} from '../controllers/userController.js';
import authUser from '../middleware/auth.js';
import { authLimiter } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  oauthExchangeSchema,
} from '../validation/schemas.js';
import { createOAuthCode } from '../services/sessionStore.js';

const userRouter = express.Router();

const firstUrl = (val) =>
  String(val || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0];

const frontendBase = (req) =>
  firstUrl(process.env.FRONTEND_URL) || req.headers.origin || 'http://localhost:5173';

const sanitizeRedirect = (val) => {
  const text = String(val || '').trim();
  if (!text || text.length > 200) return '/';
  if (!text.startsWith('/') || text.startsWith('//')) return '/';
  return text;
};

const decodeState = (val) => {
  try {
    return decodeURIComponent(String(val || ''));
  } catch {
    return '';
  }
};

const getRedirectFromState = (req) => sanitizeRedirect(decodeState(req.query?.state));

const hasStrategy = (name) => {
  if (typeof passport._strategy === 'function') return !!passport._strategy(name);
  return !!passport._strategies?.[name];
};

const startOAuth =
  (provider, options = {}) =>
  (req, res, next) => {
    if (!hasStrategy(provider)) {
      const base = frontendBase(req);
      return res.redirect(`${base}/login?oauth=missing&provider=${provider}`);
    }
    const redirect = sanitizeRedirect(req.query?.redirect);
    const state = redirect;
    return passport.authenticate(provider, { ...options, state })(req, res, next);
  };

const finishOAuth = (provider) => (req, res, next) => {
  const base = frontendBase(req);
  const redirect = getRedirectFromState(req);

  return passport.authenticate(provider, { session: false }, async (err, user) => {
    if (err || !user) {
      const reason = err?.code === 'OAUTH_EMAIL_MISSING' ? 'email' : 'failed';
      return res.redirect(
        `${base}/login?oauth=${reason}&provider=${provider}&redirect=${encodeURIComponent(redirect)}`,
      );
    }
    const code = await createOAuthCode(user._id);
    return res.redirect(
      `${base}/oauth/callback?code=${encodeURIComponent(code)}&provider=${provider}&redirect=${encodeURIComponent(redirect)}`,
    );
  })(req, res, next);
};

userRouter.post('/register', authLimiter, validate({ body: registerSchema }), registerUser);
userRouter.post('/login', authLimiter, validate({ body: loginSchema }), loginUser);
userRouter.post('/refresh', refreshUserSession);
userRouter.post('/logout', logoutUser);

userRouter.post('/admin/login', authLimiter, validate({ body: loginSchema }), adminLogin);
userRouter.post('/admin/refresh', refreshAdminSession);
userRouter.post('/admin/logout', logoutAdmin);

userRouter.post(
  '/oauth/exchange',
  authLimiter,
  validate({ body: oauthExchangeSchema }),
  exchangeOAuthCode,
);

userRouter.get('/me', authUser, getProfile);
userRouter.patch('/me', authUser, validate({ body: updateProfileSchema }), updateProfile);
userRouter.post(
  '/change-password',
  authUser,
  validate({ body: changePasswordSchema }),
  changePassword,
);
userRouter.post(
  '/forgot-password',
  authLimiter,
  validate({ body: forgotPasswordSchema }),
  forgotPassword,
);
userRouter.post(
  '/reset-password',
  authLimiter,
  validate({ body: resetPasswordSchema }),
  resetPassword,
);
userRouter.get('/oauth/google', authLimiter, startOAuth('google', { scope: ['profile', 'email'] }));
userRouter.get('/oauth/google/callback', finishOAuth('google'));
userRouter.get('/oauth/github', authLimiter, startOAuth('github', { scope: ['user:email'] }));
userRouter.get('/oauth/github/callback', finishOAuth('github'));

export default userRouter;
