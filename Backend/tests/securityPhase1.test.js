import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { findUnsafeKey } from '../middleware/security.js';
import { validateImageMagicBytes } from '../middleware/multer.js';
import { signUnsubscribeEmail } from '../controllers/newsletterController.js';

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

test('findUnsafeKey catches NoSQL operators and prototype pollution keys', () => {
  assert.equal(findUnsafeKey({ email: { $ne: '' } }), 'email.$ne');
  assert.equal(findUnsafeKey({ 'a.b': 1 }), 'a.b');
  assert.equal(findUnsafeKey(JSON.parse('{"__proto__":{"admin":true}}')), '__proto__');
  assert.equal(findUnsafeKey({ constructor: { prototype: {} } }), 'constructor');
  assert.equal(findUnsafeKey({ email: 'user@example.com', items: [{ size: 'M' }] }), null);
});

test('security headers, request-id, and x-powered-by hardening', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('x-request-id'));
  });
});

test('blocks NoSQL operator injection in body and query', async () => {
  await withServer(async (baseUrl) => {
    const bodyRes = await fetch(`${baseUrl}/api/user/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: { $gt: '' }, password: 'password123' }),
    });
    assert.equal(bodyRes.status, 400);

    const queryRes = await fetch(`${baseUrl}/api/product/list?category[$ne]=Men`);
    assert.equal(queryRes.status, 400);
  });
});

test('GET /api/product/stats hits adminAuth instead of /:id route', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/product/stats`);
    assert.equal(res.status, 401);
  });
});

test('Zod validation rejects invalid payloads on auth and cart', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/user/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'not-an-email', password: '123' }),
    });
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.success, false);
  });
});

test('newsletter unsubscribe rejects unauthorized requests without valid signature', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key';
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/newsletter/unsubscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'victim@example.com' }),
    });
    assert.equal(res.status, 403);
  });
  const sig = signUnsubscribeEmail('victim@example.com');
  assert.equal(sig.length, 64);
});

test('validateImageMagicBytes rejects spoofed non-image buffer', async () => {
  let statusCode = 200;
  let payload = null;
  let nextCalled = false;

  const req = {
    files: {
      image1: [{ fieldname: 'image1', buffer: Buffer.from('not a real png image') }],
    },
  };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      payload = body;
      return this;
    },
  };

  await validateImageMagicBytes(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 400);
  assert.equal(payload.success, false);
});

test('validateImageMagicBytes accepts genuine PNG magic bytes', async () => {
  let nextCalled = false;
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const req = {
    files: {
      image1: [{ fieldname: 'image1', buffer: pngHeader }],
    },
  };
  const res = {
    status() {
      throw new Error('Should not fail');
    },
  };

  await validateImageMagicBytes(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
});
