import 'dotenv/config';
import connectDB, { disconnectDB } from './config/mongodb.js';
import connectCloudinary from './config/cloudinary.js';
import { cacheStore, initRedis } from './config/cache.js';
import { createApp } from './app.js';
import { autoCancelPendingOrders } from './controllers/orderController.js';
import { drainTasks } from './services/taskQueue.js';
import { logError, logInfo } from './utils/logger.js';

const port = process.env.PORT || 8000;

initRedis();
connectDB();
connectCloudinary();

const app = createApp();

const server = app.listen(port, () => logInfo('server.started', { port }));

let sweepTimer = null;
if (process.env.NODE_ENV !== 'test') {
  const sweepMinutes = Number(process.env.PAYMENT_PENDING_SWEEP_MINUTES) || 5;
  autoCancelPendingOrders().catch((e) => logError('auto_cancel.error', { message: e.message }));
  sweepTimer = setInterval(
    () =>
      autoCancelPendingOrders().catch((e) => logError('auto_cancel.error', { message: e.message })),
    sweepMinutes * 60 * 1000,
  );
}

let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo('server.shutdown.start', { signal });

  if (sweepTimer) clearInterval(sweepTimer);

  server.close(async () => {
    try {
      await drainTasks(5000);
      await Promise.allSettled([disconnectDB(), cacheStore.close()]);
      logInfo('server.shutdown.complete');
      process.exit(0);
    } catch (err) {
      logError('server.shutdown.error', { message: err.message });
      process.exit(1);
    }
  });

  setTimeout(() => {
    logError('server.shutdown.forced_timeout');
    process.exit(1);
  }, 10000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
