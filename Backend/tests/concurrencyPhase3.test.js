import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../app.js';
import { canTransitionStatus } from '../services/orderLifecycle.js';
import { timingSafeEqualHex } from '../controllers/orderController.js';
import {
  bumpProductCacheVersion,
  cacheStore,
  getProductCacheVersion,
  normalizeRedisUrl,
} from '../config/cache.js';
import { drainTasks, enqueueTask } from '../services/taskQueue.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase3-test-secret-key';

const withServer = async (fn) => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('order state machine blocks invalid transitions and allows valid lifecycle', () => {
  assert.equal(canTransitionStatus('Payment Pending', 'Order Placed'), true);
  assert.equal(canTransitionStatus('Payment Pending', 'Cancelled'), true);
  assert.equal(canTransitionStatus('Order Placed', 'Packing'), true);
  assert.equal(canTransitionStatus('Delivered', 'Order Placed'), false);
  assert.equal(canTransitionStatus('Delivered', 'Cancelled'), false);
  assert.equal(canTransitionStatus('Cancelled', 'Packing'), false);
  assert.equal(canTransitionStatus('Cancelled', 'Refund Required'), true);
});

test('timingSafeEqualHex validates matching digests and rejects tampered/malformed inputs', () => {
  const sig = crypto.createHmac('sha256', 'secret').update('order_1|pay_1').digest('hex');
  assert.equal(timingSafeEqualHex(sig, sig), true);
  assert.equal(timingSafeEqualHex(sig, `${sig.slice(0, -1)}0`), false);
  assert.equal(timingSafeEqualHex(sig, 'short'), false);
  assert.equal(timingSafeEqualHex(sig, undefined), false);
});

test('distributed lock permits exactly one concurrent winner', async () => {
  cacheStore.clearMemory();
  const results = await Promise.all([
    cacheStore.acquireLock('lock:test', 30),
    cacheStore.acquireLock('lock:test', 30),
    cacheStore.acquireLock('lock:test', 30),
  ]);
  const winners = results.filter(Boolean).length;
  assert.equal(winners, 1);

  await cacheStore.releaseLock('lock:test');
  const afterRelease = await cacheStore.acquireLock('lock:test', 30);
  assert.equal(afterRelease, true);
});

test('bumpProductCacheVersion increments version in O(1)', async () => {
  cacheStore.clearMemory();
  const v1 = await getProductCacheVersion();
  await bumpProductCacheVersion();
  const v2 = await getProductCacheVersion();
  assert.notEqual(v1, v2);
});

test('normalizeRedisUrl strips accidental REDIS_URL= prefix and quotes', () => {
  assert.equal(
    normalizeRedisUrl('REDIS_URL="rediss://default:pass@host.upstash.io:6379"'),
    'rediss://default:pass@host.upstash.io:6379',
  );
  assert.equal(
    normalizeRedisUrl("  'rediss://default:pass@host.upstash.io:6379'  "),
    'rediss://default:pass@host.upstash.io:6379',
  );
});

test('enqueueTask retries transient failures and drainTasks waits for completion', async () => {
  let attempts = 0;
  enqueueTask(
    'test.flaky_email',
    async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('Transient SMTP error');
    },
    { retries: 2, baseDelayMs: 10 },
  );
  await drainTasks(2000);
  assert.equal(attempts, 2);
});

test('webhook endpoints reject invalid signatures with 400', async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_test_webhook_secret';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
  process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy';

  await withServer(async (baseUrl) => {
    const rzpRes = await fetch(`${baseUrl}/api/order/webhook/razorpay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': 'tampered_signature',
      },
      body: JSON.stringify({ event: 'payment.captured' }),
    });
    assert.equal(rzpRes.status, 400);

    const stripeRes = await fetch(`${baseUrl}/api/order/webhook/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 't=123,v1=tampered',
      },
      body: JSON.stringify({ type: 'checkout.session.completed' }),
    });
    assert.equal(stripeRes.status, 400);
  });
});

test('GET /ready reports 503 when MongoDB is disconnected', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/ready`);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.checks.mongodb, 'down');
  });
});

test('authLimiter blocks brute-force bursts with HTTP 429', async () => {
  await withServer(async (baseUrl) => {
    let lastStatus = 200;
    for (let i = 0; i < 18; i += 1) {
      const res = await fetch(`${baseUrl}/api/user/forgot-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'invalid-email' }),
      });
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }
    assert.equal(lastStatus, 429);
  });
});
