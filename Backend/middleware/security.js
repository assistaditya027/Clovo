import crypto from 'crypto';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { logWarn } from '../utils/logger.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively inspects untrusted input for MongoDB operator keys ($...)
 * or prototype-pollution keys (__proto__, constructor, prototype).
 */
export const findUnsafeKey = (value, path = '') => {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findUnsafeKey(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }

  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key.includes('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) {
        return path ? `${path}.${key}` : key;
      }
      const hit = findUnsafeKey(value[key], path ? `${path}.${key}` : key);
      if (hit) return hit;
    }
  }

  return null;
};

/**
 * Express-5-safe request sanitizer that blocks NoSQL operators ($gt, $ne, etc.)
 * and prototype-pollution payloads before controllers execute.
 */
export const sanitizeRequest = (req, res, next) => {
  const sources = [
    ['body', req.body],
    ['query', req.query],
    ['params', req.params],
  ];

  for (const [label, data] of sources) {
    if (!data || typeof data !== 'object') continue;
    const unsafeKey = findUnsafeKey(data);
    if (unsafeKey) {
      logWarn('security.nosql_injection_blocked', {
        requestId: req.id,
        path: req.originalUrl,
        source: label,
        key: unsafeKey,
        ip: req.ip,
      });
      return res.status(400).json({
        success: false,
        message: 'Invalid request payload',
      });
    }
  }

  return next();
};

/**
 * Attaches a unique correlation ID to every request for tracing and audit logs.
 */
export const requestContext = (req, res, next) => {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  req.id = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
};

export const securityHeaders = () =>
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });

const buildLimiter = ({ windowMs, limit, message, skip }) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip,
    handler: (req, res) => {
      logWarn('security.rate_limit_exceeded', {
        requestId: req.id,
        path: req.originalUrl,
        ip: req.ip,
      });
      res.status(429).json({ success: false, message });
    },
  });

export const apiLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_API_PER_MIN) || 150,
  message: 'Too many requests, please try again shortly.',
  skip: (req) =>
    req.path === '/health' ||
    req.path === '/ready' ||
    req.path.startsWith('/api/order/webhook/'),
});

export const authLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_AUTH_PER_15M) || 15,
  message: 'Too many authentication attempts. Please try again in 15 minutes.',
});

export const orderLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_ORDER_PER_MIN) || 20,
  message: 'Too many order requests. Please wait a moment.',
});

export const newsletterLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_NEWSLETTER_PER_15M) || 10,
  message: 'Too many subscription requests. Please try again later.',
});
