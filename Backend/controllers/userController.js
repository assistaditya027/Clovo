import userModel from '../models/userModel.js';
import newsletterModel from '../models/newsletterModel.js';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import {
  createAccessToken,
  createRefreshToken,
  REFRESH_TTL_SECONDS,
  verifyAccessToken,
  verifyRefreshToken,
} from '../utils/jwt.js';
import {
  blockAccessToken,
  consumeOAuthCode,
  consumeRefreshSession,
  invalidateUserAuthState,
  revokeRefreshFamily,
  saveRefreshSession,
  setUserAuthState,
} from '../services/sessionStore.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';

const CUSTOMER_COOKIE = 'clovo_rt';
const ADMIN_COOKIE = 'clovo_admin_rt';

const refreshCookieOptions = () => {
  const isProd = process.env.NODE_ENV === 'production';
  const sameSite = process.env.COOKIE_SAMESITE || 'lax';
  return {
    httpOnly: true,
    secure: isProd || sameSite === 'none',
    sameSite,
    path: '/api/user',
    maxAge: REFRESH_TTL_SECONDS * 1000,
  };
};

const clearRefreshCookie = (res, cookieName) => {
  const opts = refreshCookieOptions();
  res.clearCookie(cookieName, {
    httpOnly: opts.httpOnly,
    secure: opts.secure,
    sameSite: opts.sameSite,
    path: opts.path,
  });
};

const issueSessionTokens = async (res, user, cookieName, familyId) => {
  const accessToken = createAccessToken(user);
  const refresh = createRefreshToken(user, familyId);

  await saveRefreshSession({
    jti: refresh.jti,
    familyId: refresh.familyId,
    userId: refresh.id,
    role: refresh.role,
    tv: refresh.tv,
  });
  await setUserAuthState(refresh.id, refresh.role, refresh.tv);

  res.cookie(cookieName, refresh.token, refreshCookieOptions());
  return accessToken;
};

// Routes for user login
const loginUser = async (req, res) => {
  try {
    const { email, password } = req.validated?.body || req.body;
    const normalizedEmail = String(email).trim().toLowerCase();

    const user = await userModel.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      logWarn('auth.login.failed', { requestId: req.id, email: normalizedEmail });
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    const token = await issueSessionTokens(res, user, CUSTOMER_COOKIE);
    logInfo('auth.login.success', { requestId: req.id, userId: user._id });
    return res.json({ success: true, token });
  } catch (error) {
    logError('auth.login.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to sign in right now' });
  }
};

// Routes for user registration
const registerUser = async (req, res) => {
  try {
    const { name, email, password } = req.validated?.body || req.body;
    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedName = String(name).trim();

    const exists = await userModel.findOne({ email: normalizedEmail }).select('_id').lean();
    if (exists) {
      return res.status(409).json({ success: false, message: 'User already exists' });
    }

    const salt = await bcrypt.genSalt(12);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = new userModel({
      name: normalizedName,
      email: normalizedEmail,
      password: hashedPassword,
      role: 'customer',
    });

    const user = await newUser.save();
    const token = await issueSessionTokens(res, user, CUSTOMER_COOKIE);

    logInfo('auth.register.success', { requestId: req.id, userId: user._id });
    return res.status(201).json({ success: true, token });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ success: false, message: 'User already exists' });
    }
    logError('auth.register.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to register right now' });
  }
};

// Routes for admin login (DB-backed RBAC with one-time bootstrap if no admin exists yet)
const adminLogin = async (req, res) => {
  try {
    const { email, password } = req.validated?.body || req.body;
    const normalizedEmail = String(email).trim().toLowerCase();

    let adminUser = await userModel.findOne({ email: normalizedEmail, role: 'admin' });

    if (!adminUser) {
      const adminCount = await userModel.countDocuments({ role: 'admin' });
      const envEmail = String(process.env.ADMIN_EMAIL || '')
        .trim()
        .toLowerCase();
      const envPass = String(process.env.ADMIN_PASSWORD || '');

      if (adminCount === 0 && envEmail && envPass && normalizedEmail === envEmail && password === envPass) {
        const salt = await bcrypt.genSalt(12);
        const hashedPassword = await bcrypt.hash(envPass, salt);
        adminUser = await userModel.findOneAndUpdate(
          { email: envEmail },
          {
            $set: {
              name: 'Admin',
              email: envEmail,
              password: hashedPassword,
              role: 'admin',
              emailVerified: true,
            },
          },
          { upsert: true, new: true },
        );
        logWarn('auth.admin.bootstrapped', { requestId: req.id, email: envEmail });
      }
    }

    if (!adminUser || !(await bcrypt.compare(password, adminUser.password))) {
      logWarn('auth.admin.login.failed', { requestId: req.id, email: normalizedEmail });
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const token = await issueSessionTokens(res, adminUser, ADMIN_COOKIE);
    logInfo('auth.admin.login.success', { requestId: req.id, userId: adminUser._id });
    return res.json({ success: true, token });
  } catch (error) {
    logError('auth.admin.login.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to sign in right now' });
  }
};

const handleRefresh = (cookieName, requiredRole = null) => async (req, res) => {
  try {
    const rawRefresh = req.cookies?.[cookieName];
    if (!rawRefresh) {
      return res.status(401).json({ success: false, message: 'No refresh session' });
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(rawRefresh);
    } catch {
      clearRefreshCookie(res, cookieName);
      return res.status(401).json({ success: false, message: 'Invalid or expired refresh token' });
    }

    const consumed = await consumeRefreshSession(decoded.jti, decoded.familyId);
    if (!consumed.valid) {
      clearRefreshCookie(res, cookieName);
      if (consumed.reason === 'reuse_detected') {
        logWarn('security.refresh_token_reuse_detected', {
          requestId: req.id,
          userId: decoded.id,
          familyId: decoded.familyId,
        });
      }
      return res.status(401).json({ success: false, message: 'Session expired. Please sign in again.' });
    }

    const user = await userModel.findById(decoded.id).select('role tokenVersion').lean();
    if (!user || (user.tokenVersion ?? 0) !== (decoded.tv ?? 0)) {
      await revokeRefreshFamily(decoded.familyId);
      clearRefreshCookie(res, cookieName);
      return res.status(401).json({ success: false, message: 'Session invalidated. Please sign in again.' });
    }

    if (requiredRole && user.role !== requiredRole) {
      await revokeRefreshFamily(decoded.familyId);
      clearRefreshCookie(res, cookieName);
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const token = await issueSessionTokens(res, user, cookieName, decoded.familyId);
    return res.json({ success: true, token });
  } catch (error) {
    logError('auth.refresh.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to refresh session' });
  }
};

const refreshUserSession = handleRefresh(CUSTOMER_COOKIE);
const refreshAdminSession = handleRefresh(ADMIN_COOKIE, 'admin');

const handleLogout = (cookieName) => async (req, res) => {
  try {
    const accessToken =
      req.headers.token || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (accessToken) {
      try {
        const decoded = verifyAccessToken(accessToken);
        await blockAccessToken(decoded.jti, decoded.exp);
      } catch {
        // Ignore already-expired access tokens on logout
      }
    }

    const rawRefresh = req.cookies?.[cookieName];
    if (rawRefresh) {
      try {
        const decoded = verifyRefreshToken(rawRefresh);
        await revokeRefreshFamily(decoded.familyId);
      } catch {
        // Ignore invalid cookie on logout
      }
    }

    clearRefreshCookie(res, cookieName);
    return res.json({ success: true, message: 'Logged out' });
  } catch (error) {
    logError('auth.logout.error', { requestId: req.id, message: error.message });
    clearRefreshCookie(res, cookieName);
    return res.json({ success: true, message: 'Logged out' });
  }
};

const logoutUser = handleLogout(CUSTOMER_COOKIE);
const logoutAdmin = handleLogout(ADMIN_COOKIE);

const exchangeOAuthCode = async (req, res) => {
  try {
    const { code } = req.validated?.body || req.body;
    const userId = await consumeOAuthCode(code);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Invalid or expired OAuth code' });
    }

    const user = await userModel.findById(userId).select('role tokenVersion').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const token = await issueSessionTokens(res, user, CUSTOMER_COOKIE);
    logInfo('auth.oauth.exchanged', { requestId: req.id, userId });
    return res.json({ success: true, token });
  } catch (error) {
    logError('auth.oauth.exchange.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'OAuth sign-in failed' });
  }
};

const getProfile = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const user = await userModel.findById(userId).select('name email createdAt updatedAt').lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const newsletter = await newsletterModel.findOne({ email: user.email }).select('status').lean();
    const newsletterStatus = newsletter?.status || 'unsubscribed';

    return res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      newsletterStatus,
    });
  } catch (error) {
    logError('user.profile.get.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load profile' });
  }
};

const updateProfile = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const { name, email } = req.validated?.body || req.body;
    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedName = String(name).trim();

    const user = await userModel.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const oldEmail = user.email;
    if (normalizedEmail !== oldEmail) {
      const exists = await userModel.findOne({ email: normalizedEmail }).select('_id').lean();
      if (exists) return res.status(409).json({ success: false, message: 'Email already in use' });
    }

    user.name = normalizedName;
    user.email = normalizedEmail;
    await user.save();

    if (oldEmail !== normalizedEmail) {
      const existingNewsletter = await newsletterModel.findOne({ email: oldEmail });
      if (existingNewsletter) {
        const target = await newsletterModel.findOne({ email: normalizedEmail });
        if (target) {
          if (existingNewsletter.status === 'subscribed' && target.status !== 'subscribed') {
            target.status = 'subscribed';
            await target.save();
          }
          await newsletterModel.deleteOne({ _id: existingNewsletter._id });
        } else {
          existingNewsletter.email = normalizedEmail;
          await existingNewsletter.save();
        }
      }
    }

    return res.json({
      success: true,
      user: { id: user._id, name: user.name, email: user.email },
    });
  } catch (error) {
    logError('user.profile.update.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update profile' });
  }
};

const changePassword = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const { currentPassword, newPassword } = req.validated?.body || req.body;

    const user = await userModel.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch)
      return res.status(400).json({ success: false, message: 'Current password is incorrect' });

    const salt = await bcrypt.genSalt(12);
    user.password = await bcrypt.hash(newPassword, salt);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    await invalidateUserAuthState(user._id);
    if (req.tokenJti) await blockAccessToken(req.tokenJti, req.tokenExp);

    // Issue a fresh rotated session for the current client so they aren't locked out
    const token = await issueSessionTokens(res, user, CUSTOMER_COOKIE);

    logInfo('auth.password.changed', { requestId: req.id, userId });
    return res.json({ success: true, message: 'Password updated', token });
  } catch (error) {
    logError('auth.password.change.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update password' });
  }
};

const firstUrl = (val) =>
  String(val || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0];

const buildResetLink = (req, token, email) => {
  const base = firstUrl(process.env.FRONTEND_URL) || req.headers.origin || 'http://localhost:5173';
  const encodedEmail = encodeURIComponent(email);
  return `${base}/reset-password?token=${token}&email=${encodedEmail}`;
};

const sendResetEmail = async (to, resetLink) => {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || 'no-reply@example.com';

  if (!host || !user || !pass) {
    logWarn('auth.reset.smtp_unconfigured');
    return false;
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  const html = `
      <div style="font-family: Arial, sans-serif; color:#111; line-height:1.5; max-width:560px; margin:0 auto;">
        <div style="padding:24px 24px 8px;">
          <h2 style="margin:0 0 8px; font-size:20px;">Reset your password</h2>
          <p style="margin:0 0 16px; color:#555;">We received a request to reset your password. Click the button below to continue.</p>
          <a href="${resetLink}" style="display:inline-block; background:#111; color:#fff; text-decoration:none; padding:10px 16px; border-radius:6px; font-size:14px;">
            Reset Password
          </a>
          <p style="margin:16px 0 0; font-size:12px; color:#777;">
            This link will expire in 1 hour. If you didn’t request this, you can safely ignore this email.
          </p>
        </div>
        <div style="padding:0 24px 24px; font-size:12px; color:#999;">
          <p style="margin:16px 0 6px;">Having trouble? Copy and paste this URL into your browser:</p>
          <p style="margin:0; word-break:break-all;">
            <a href="${resetLink}" style="color:#555; text-decoration:underline;">${resetLink}</a>
          </p>
        </div>
      </div>
    `;

  await transporter.sendMail({
    from,
    to,
    subject: 'Reset your password',
    text: `Reset your password: ${resetLink}`,
    html,
  });

  logInfo('auth.reset.email_sent');
  return true;
};

const forgotPassword = async (req, res) => {
  try {
    const { email } = req.validated?.body || req.body;
    const normalizedEmail = String(email).trim().toLowerCase();

    const user = await userModel.findOne({ email: normalizedEmail });

    if (!user) {
      return res.json({
        success: true,
        message: 'If the email exists, a reset link has been sent.',
      });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000);

    user.resetPasswordToken = tokenHash;
    user.resetPasswordExpires = expires;
    await user.save();

    const resetLink = buildResetLink(req, token, normalizedEmail);

    try {
      await sendResetEmail(normalizedEmail, resetLink);
    } catch (emailError) {
      logError('auth.reset.email_failed', { requestId: req.id, message: emailError.message });
    }

    return res.json({
      success: true,
      message: 'If the email exists, a reset link has been sent.',
    });
  } catch (error) {
    logError('auth.forgot_password.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to process request' });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { token, email, newPassword } = req.validated?.body || req.body;
    const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');

    const user = await userModel.findOne({
      email: String(email).trim().toLowerCase(),
      resetPasswordToken: tokenHash,
      resetPasswordExpires: { $gt: new Date() },
    });

    if (!user) return res.status(400).json({ success: false, message: 'Invalid or expired token' });

    const salt = await bcrypt.genSalt(12);
    user.password = await bcrypt.hash(newPassword, salt);
    user.resetPasswordToken = '';
    user.resetPasswordExpires = null;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    await invalidateUserAuthState(user._id);

    logInfo('auth.password.reset', { requestId: req.id, userId: user._id });
    return res.json({ success: true, message: 'Password reset successful' });
  } catch (error) {
    logError('auth.reset_password.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unable to reset password' });
  }
};

export {
  loginUser,
  registerUser,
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
};
