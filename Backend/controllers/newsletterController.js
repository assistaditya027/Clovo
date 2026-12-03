import crypto from 'crypto';
import newsletterModel from '../models/newsletterModel.js';
import userModel from '../models/userModel.js';
import { logError, logInfo } from '../utils/logger.js';

export const signUnsubscribeEmail = (email) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not configured');
  return crypto.createHmac('sha256', secret).update(`unsubscribe:${email}`).digest('hex');
};

const verifyUnsubscribeSig = (email, sig) => {
  if (typeof sig !== 'string' || !sig) return false;
  const expected = signUnsubscribeEmail(email);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const subscribe = async (req, res) => {
  try {
    const { email } = req.validated?.body || req.body;

    const existing = await newsletterModel.findOne({ email });
    if (existing) {
      if (existing.status !== 'subscribed') {
        existing.status = 'subscribed';
        await existing.save();
      }
      logInfo('newsletter.subscribe.exists', { requestId: req.id });
      return res.json({ success: true, message: 'Already subscribed' });
    }

    await newsletterModel.create({
      email,
      source: 'web',
      ip: req.ip || '',
      userAgent: req.headers['user-agent'] || '',
    });

    logInfo('newsletter.subscribe.created', { requestId: req.id });
    return res.status(201).json({ success: true, message: 'Subscribed' });
  } catch (error) {
    if (error?.code === 11000) return res.json({ success: true, message: 'Already subscribed' });
    logError('newsletter.subscribe.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Subscription failed' });
  }
};

const unsubscribe = async (req, res) => {
  try {
    const { email, sig } = req.validated?.body || req.body;

    let authorized = verifyUnsubscribeSig(email, sig);
    if (!authorized && req.userId) {
      const user = await userModel.findById(req.userId).select('email').lean();
      if (user?.email?.toLowerCase() === email) {
        authorized = true;
      }
    }

    if (!authorized) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized unsubscribe request',
      });
    }

    const existing = await newsletterModel.findOne({ email });
    if (!existing) {
      logInfo('newsletter.unsubscribe.missing', { requestId: req.id });
      return res.json({ success: true, message: 'Unsubscribed' });
    }

    if (existing.status !== 'unsubscribed') {
      existing.status = 'unsubscribed';
      await existing.save();
    }

    logInfo('newsletter.unsubscribe.updated', { requestId: req.id });
    return res.json({ success: true, message: 'Unsubscribed' });
  } catch (error) {
    logError('newsletter.unsubscribe.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Unsubscribe failed' });
  }
};

export { subscribe, unsubscribe };
