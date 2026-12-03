import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'benchmark-secret-key';
process.env.RATE_LIMIT_API_PER_MIN = '1000000';

const { createApp } = await import('../app.js');
const { cacheStore, getProductCacheVersion } = await import('../config/cache.js');

const percentile = (sorted, p) => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
};

const runLoadStage = async ({ url, concurrency, durationMs }) => {
  const latencies = [];
  let total = 0;
  let errors = 0;
  let cacheHits = 0;
  const endAt = performance.now() + durationMs;

  const worker = async () => {
    while (performance.now() < endAt) {
      const t0 = performance.now();
      try {
        const res = await fetch(url);
        await res.arrayBuffer();
        const dt = performance.now() - t0;
        latencies.push(dt);
        total += 1;
        if (res.status >= 400) errors += 1;
        if (res.headers.get('x-cache') === 'HIT') cacheHits += 1;
      } catch {
        errors += 1;
        total += 1;
      }
    }
  };

  const tStart = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = (performance.now() - tStart) / 1000;

  latencies.sort((a, b) => a - b);
  return {
    concurrency,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    totalRequests: total,
    rps: Number((total / elapsedSec).toFixed(1)),
    errorRatePct: Number(((errors / Math.max(total, 1)) * 100).toFixed(2)),
    cacheHits,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };
};

const main = async () => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Seed exact cache-aside key for GET /api/product/list default query
    const version = await getProductCacheVersion();
    const keyPayload = JSON.stringify({
      category: '',
      subCategory: '',
      bestSeller: '',
      featured: '',
      minPrice: '',
      maxPrice: '',
      search: '',
      sortField: 'date',
      sortOrder: -1,
      pageNum: 1,
      limitNum: 20,
    });
    const hash = crypto.createHash('sha1').update(keyPayload).digest('hex');
    const sampleProducts = Array.from({ length: 20 }, (_, i) => ({
      _id: `65a0000000000000000000${String(i).padStart(2, '0')}`,
      name: `Clovo Product ${i + 1}`,
      price: 999 + i * 100,
      category: 'Men',
      subCategory: 'Topwear',
      sizes: ['S', 'M', 'L'],
      published: true,
    }));

    await cacheStore.setJson(
      `products:list:v${version}:${hash}`,
      {
        products: sampleProducts,
        pagination: { total: 20, page: 1, limit: 20, totalPages: 1 },
      },
      300,
    );

    // Warmup
    await fetch(`${baseUrl}/api/product/list`);

    const stage50 = await runLoadStage({
      url: `${baseUrl}/api/product/list`,
      concurrency: 50,
      durationMs: 4000,
    });

    const stage100 = await runLoadStage({
      url: `${baseUrl}/api/product/list`,
      concurrency: 100,
      durationMs: 4000,
    });

    console.log(JSON.stringify({ benchmark: 'clovo_catalog_cache_aside', stages: [stage50, stage100] }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
