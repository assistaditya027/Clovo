import Redis from 'ioredis';
import { logError, logInfo, logWarn } from '../utils/logger.js';

const memoryStore = new Map();
let redisClient = null;
let redisHealthy = false;

const purgeIfExpired = (key) => {
  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return entry;
};

export const normalizeRedisUrl = (raw) => {
  let url = String(raw || '').trim();
  if (url.startsWith('REDIS_URL=')) {
    url = url.slice('REDIS_URL='.length).trim();
  }
  if (
    (url.startsWith('"') && url.endsWith('"')) ||
    (url.startsWith("'") && url.endsWith("'"))
  ) {
    url = url.slice(1, -1).trim();
  }
  return url;
};

export const initRedis = () => {
  const url = normalizeRedisUrl(process.env.REDIS_URL);
  if (!url || redisClient) return redisClient;

  redisClient = new Redis(url, {
    family: 0,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    retryStrategy: (times) => Math.min(times * 200, 5000),
  });

  redisClient.on('ready', () => {
    redisHealthy = true;
    logInfo('redis.connected');
  });

  redisClient.on('error', (err) => {
    redisHealthy = false;
    logWarn('redis.error', { message: err.message });
  });

  redisClient.on('close', () => {
    redisHealthy = false;
  });

  return redisClient;
};

const activeRedis = () => (redisClient && redisHealthy ? redisClient : null);

export const cacheStore = {
  async get(key) {
    const r = activeRedis();
    if (r) {
      try {
        return await r.get(key);
      } catch (err) {
        logError('redis.get.fallback', { message: err.message });
      }
    }
    const entry = purgeIfExpired(key);
    return entry ? entry.value : null;
  },

  async set(key, value, ttlSeconds = 0) {
    const str = String(value);
    const r = activeRedis();
    if (r) {
      try {
        if (ttlSeconds > 0) return await r.set(key, str, 'EX', ttlSeconds);
        return await r.set(key, str);
      } catch (err) {
        logError('redis.set.fallback', { message: err.message });
      }
    }
    const expiresAt = ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0;
    memoryStore.set(key, { value: str, expiresAt });
    return 'OK';
  },

  async del(key) {
    const r = activeRedis();
    if (r) {
      try {
        return await r.del(key);
      } catch (err) {
        logError('redis.del.fallback', { message: err.message });
      }
    }
    return memoryStore.delete(key) ? 1 : 0;
  },

  async incr(key, ttlSeconds = 0) {
    const r = activeRedis();
    if (r) {
      try {
        const next = await r.incr(key);
        if (ttlSeconds > 0 && next === 1) await r.expire(key, ttlSeconds);
        return next;
      } catch (err) {
        logError('redis.incr.fallback', { message: err.message });
      }
    }
    const entry = purgeIfExpired(key);
    const next = (entry ? Number(entry.value) || 0 : 0) + 1;
    const expiresAt = entry?.expiresAt || (ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0);
    memoryStore.set(key, { value: String(next), expiresAt });
    return next;
  },

  async acquireLock(key, ttlSeconds = 60) {
    const r = activeRedis();
    if (r) {
      try {
        const res = await r.set(key, '1', 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      } catch (err) {
        logError('redis.lock.fallback', { message: err.message });
      }
    }
    const entry = purgeIfExpired(key);
    if (entry) return false;
    memoryStore.set(key, { value: '1', expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  },

  async releaseLock(key) {
    return this.del(key);
  },

  async getJson(key) {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  },

  async setJson(key, obj, ttlSeconds = 0) {
    return this.set(key, JSON.stringify(obj), ttlSeconds);
  },

  async ping() {
    const r = activeRedis();
    if (!normalizeRedisUrl(process.env.REDIS_URL)) return { mode: 'memory', ok: true };
    if (!r) return { mode: 'redis', ok: false };
    try {
      const pong = await r.ping();
      return { mode: 'redis', ok: pong === 'PONG' };
    } catch {
      return { mode: 'redis', ok: false };
    }
  },

  async close() {
    if (redisClient) {
      try {
        await redisClient.quit();
      } catch {
        redisClient.disconnect();
      }
      redisClient = null;
      redisHealthy = false;
    }
  },

  clearMemory() {
    memoryStore.clear();
  },
};

export const getProductCacheVersion = async () => {
  const v = await cacheStore.get('products:version');
  return v || '0';
};

export const bumpProductCacheVersion = async () => {
  return cacheStore.incr('products:version');
};
