const SENSITIVE_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'secret',
  'razorpay_signature',
  'stripe-signature',
]);

const redactObject = (value, depth = 0) => {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redactObject(item, depth + 1));
  if (typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v, depth + 1);
      }
    }
    return out;
  }
  return value;
};

const baseLog = (level, event, data = {}) => {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...redactObject(data),
  };
  const line = JSON.stringify(payload);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

export const logInfo = (event, data) => baseLog('info', event, data);
export const logWarn = (event, data) => baseLog('warn', event, data);
export const logError = (event, data) => baseLog('error', event, data);
