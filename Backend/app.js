import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import passport from 'passport';
import configurePassport from './config/passport.js';
import { cacheStore } from './config/cache.js';
import userRouter from './routes/userRoute.js';
import productRouter from './routes/productRoute.js';
import cartRouter from './routes/cartRoute.js';
import orderRouter from './routes/orderRoute.js';
import wishlistRouter from './routes/wishlistRoute.js';
import newsletterRouter from './routes/newsletterRoute.js';
import { stripeWebhook, razorpayWebhook } from './controllers/orderController.js';
import {
  apiLimiter,
  requestContext,
  sanitizeRequest,
  securityHeaders,
} from './middleware/security.js';
import { logError } from './utils/logger.js';

const readOrigins = (val) =>
  String(val || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

export const createApp = () => {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(requestContext);
  app.use(securityHeaders());

  // ── WEBHOOKS FIRST — must receive raw body before express.json() ─────────────
  app.post('/api/order/webhook/stripe', express.raw({ type: 'application/json' }), stripeWebhook);
  app.post(
    '/api/order/webhook/razorpay',
    express.raw({ type: 'application/json' }),
    razorpayWebhook,
  );

  // ── CORS (fail closed in production when no origins configured) ──────────────
  const allowedOrigins = Array.from(
    new Set([
      ...readOrigins(process.env.CORS_ORIGINS),
      ...readOrigins(process.env.FRONTEND_URL),
      ...readOrigins(process.env.ADMIN_FRONTEND_URL),
    ]),
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, true);
        if (allowedOrigins.length === 0 && process.env.NODE_ENV !== 'production') {
          return cb(null, true);
        }
        const err = new Error('Not allowed by CORS');
        err.status = 403;
        return cb(err);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));
  app.use(cookieParser());
  app.use(sanitizeRequest);
  app.use(apiLimiter);

  configurePassport(passport);
  app.use(passport.initialize());

  // ── ROUTES ───────────────────────────────────────────────────────────────────
  app.use('/api/user', userRouter);
  app.use('/api/product', productRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/wishlist', wishlistRouter);
  app.use('/api/order', orderRouter);
  app.use('/api/newsletter', newsletterRouter);

  app.get('/health', (_req, res) =>
    res.json({ success: true, status: 'ok', uptime: Math.round(process.uptime()) }),
  );
  app.get('/ready', async (_req, res) => {
    const mongoReady = mongoose.connection.readyState === 1;
    const cacheStatus = await cacheStore.ping();
    const ready = mongoReady && cacheStatus.ok;
    return res.status(ready ? 200 : 503).json({
      success: ready,
      checks: {
        mongodb: mongoReady ? 'up' : 'down',
        cache: cacheStatus,
      },
    });
  });
  app.get('/', (_req, res) => res.json({ success: true, message: 'Clovo API is running' }));

  app.use((req, res) => {
    res.status(404).json({ success: false, message: `Route ${req.method} ${req.path} not found` });
  });

  app.use((err, req, res, _next) => {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res
        .status(400)
        .json({ success: false, message: 'File too large. Max 5 MB per image.' });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ success: false, message: 'Too many files uploaded (max 4).' });
    }
    if (err.message?.startsWith('Unsupported file type')) {
      return res.status(400).json({ success: false, message: err.message });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, message: 'Malformed JSON body' });
    }
    if (err.status === 403) {
      return res.status(403).json({ success: false, message: 'Not allowed by CORS' });
    }

    logError('server.unhandled_error', {
      requestId: req.id,
      path: req.originalUrl,
      message: err.message,
    });
    return res.status(500).json({ success: false, message: 'Internal server error' });
  });

  return app;
};
