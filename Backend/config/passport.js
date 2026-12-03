import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { Strategy as GitHubStrategy } from 'passport-github2';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import userModel from '../models/userModel.js';

const normalizeEmail = (email) =>
  String(email || '')
    .trim()
    .toLowerCase();

const fallbackName = (email, profile) => {
  if (profile?.displayName) return profile.displayName;
  if (profile?.username) return profile.username;
  if (email) return email.split('@')[0];
  return 'User';
};

const extractVerifiedEmail = (provider, profile) => {
  const emails = Array.isArray(profile?.emails) ? profile.emails : [];
  if (provider === 'google') {
    const emailVerified = profile?._json?.email_verified;
    if (emailVerified === false) return null;
    const primary = emails.find((e) => e.verified !== false) || emails[0];
    return primary?.value || null;
  }

  // GitHub: only trust verified emails when verification metadata is provided
  const verifiedEntry = emails.find((e) => e.verified === true);
  if (verifiedEntry?.value) return verifiedEntry.value;
  if (emails.length > 0 && emails[0].verified === undefined) {
    return emails[0].value;
  }
  return null;
};

const findOrCreateOAuthUser = async ({ provider, providerId, email, name, avatar }) => {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    const error = new Error('Verified email not available from provider');
    error.code = 'OAUTH_EMAIL_MISSING';
    throw error;
  }

  const providerField = provider === 'google' ? 'oauth.googleId' : 'oauth.githubId';

  let user = await userModel.findOne({ [providerField]: providerId });
  if (user) {
    user.oauth = user.oauth || {};
    user.oauth.lastLoginProvider = provider;
    user.emailVerified = true;
    if (avatar && !user.avatar) user.avatar = avatar;
    if (name && !user.name) user.name = name;
    await user.save();
    return user;
  }

  user = await userModel.findOne({ email: normalizedEmail });
  if (user) {
    // Prevent OAuth pre-hijacking: if an attacker pre-created an unverified password account
    // with this email before the real owner signed in via OAuth, rotate password & tokens.
    if (!user.emailVerified) {
      const salt = await bcrypt.genSalt(12);
      user.password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), salt);
      user.tokenVersion = (user.tokenVersion || 0) + 1;
    }
    user.emailVerified = true;
    user.oauth = user.oauth || {};
    if (provider === 'google' && !user.oauth.googleId) user.oauth.googleId = providerId;
    if (provider === 'github' && !user.oauth.githubId) user.oauth.githubId = providerId;
    user.oauth.lastLoginProvider = provider;
    if (avatar && !user.avatar) user.avatar = avatar;
    if (name && !user.name) user.name = name;
    await user.save();
    return user;
  }

  const randomPassword = crypto.randomBytes(32).toString('hex');
  const salt = await bcrypt.genSalt(12);
  const hashedPassword = await bcrypt.hash(randomPassword, salt);

  const newUser = new userModel({
    name: name || fallbackName(normalizedEmail, null),
    email: normalizedEmail,
    password: hashedPassword,
    emailVerified: true,
    avatar: avatar || '',
    oauth: {
      googleId: provider === 'google' ? providerId : '',
      githubId: provider === 'github' ? providerId : '',
      lastLoginProvider: provider,
    },
  });

  return newUser.save();
};

const configurePassport = (passport) => {
  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const googleCallbackUrl = process.env.GOOGLE_CALLBACK_URL;

  if (googleClientId && googleClientSecret && googleCallbackUrl) {
    passport.use(
      new GoogleStrategy(
        {
          clientID: googleClientId,
          clientSecret: googleClientSecret,
          callbackURL: googleCallbackUrl,
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const email = extractVerifiedEmail('google', profile);
            const name = fallbackName(email, profile);
            const avatar = profile?.photos?.[0]?.value || '';
            const user = await findOrCreateOAuthUser({
              provider: 'google',
              providerId: profile.id,
              email,
              name,
              avatar,
            });
            done(null, user);
          } catch (error) {
            done(error);
          }
        },
      ),
    );
  } else {
    console.warn('[oauth] Google OAuth is not configured (missing env vars).');
  }

  const githubClientId = process.env.GITHUB_CLIENT_ID;
  const githubClientSecret = process.env.GITHUB_CLIENT_SECRET;
  const githubCallbackUrl = process.env.GITHUB_CALLBACK_URL;

  if (githubClientId && githubClientSecret && githubCallbackUrl) {
    passport.use(
      new GitHubStrategy(
        {
          clientID: githubClientId,
          clientSecret: githubClientSecret,
          callbackURL: githubCallbackUrl,
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const email = extractVerifiedEmail('github', profile);
            const name = fallbackName(email, profile);
            const avatar = profile?.photos?.[0]?.value || '';
            const user = await findOrCreateOAuthUser({
              provider: 'github',
              providerId: profile.id,
              email,
              name,
              avatar,
            });
            done(null, user);
          } catch (error) {
            done(error);
          }
        },
      ),
    );
  } else {
    console.warn('[oauth] GitHub OAuth is not configured (missing env vars).');
  }
};

export default configurePassport;
