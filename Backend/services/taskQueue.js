import { logError, logInfo, logWarn } from '../utils/logger.js';

const pendingTasks = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Dispatches non-critical side effects (confirmation/status emails) asynchronously
 * with bounded exponential backoff retries so HTTP endpoints stay fast and non-blocking.
 */
export const enqueueTask = (name, fn, { retries = 2, baseDelayMs = 500 } = {}) => {
  const run = (async () => {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        await fn();
        if (attempt > 0) logInfo('task.retry.succeeded', { name, attempt });
        return;
      } catch (err) {
        if (attempt === retries) {
          logError('task.failed', { name, attempts: attempt + 1, message: err.message });
          return;
        }
        logWarn('task.retry.scheduled', { name, attempt: attempt + 1, message: err.message });
        await sleep(baseDelayMs * 2 ** attempt);
      }
    }
  })();

  pendingTasks.add(run);
  run.finally(() => pendingTasks.delete(run));
  return run;
};

export const drainTasks = async (timeoutMs = 5000) => {
  if (pendingTasks.size === 0) return;
  await Promise.race([
    Promise.allSettled(Array.from(pendingTasks)),
    sleep(timeoutMs),
  ]);
};
