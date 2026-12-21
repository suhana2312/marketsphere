import 'dotenv/config';
import { loadConfig } from './config';
import { MarketDatabase } from './db/database';
import { seedDatabase } from './db/seed';
import { createApp } from './app';
import { InventoryService } from './services/inventory';

const config = loadConfig();
const db = new MarketDatabase(config.sqliteDbPath);
seedDatabase(db);

const { app, logger, metrics } = createApp(db, config);
const inventory = new InventoryService(db);

const server = app.listen(config.apiPort, '0.0.0.0', () => {
  logger.info('server_started', {
    port: config.apiPort,
    env: config.appEnv,
    dbDriver: config.dbDriver,
    dbPath: db.dbPath,
    aiEnabled: config.aiEnabled,
  });
});

// Background worker: sweep expired inventory reservations cleanly
const sweepTimer = setInterval(() => {
  try {
    const count = inventory.sweepExpiredReservations();
    if (count > 0) {
      metrics.reservationsExpiredTotal += count;
      logger.info('reservations_expired', { count });
    }
  } catch (err) {
    logger.error('reservation_sweep_failed', { error: String(err) });
  }
}, config.reservationSweepIntervalMs);
sweepTimer.unref();

// Graceful shutdown
function shutdown(signal: string): void {
  logger.info('shutdown_initiated', { signal });
  clearInterval(sweepTimer);
  server.close(() => {
    db.close();
    logger.info('shutdown_complete');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
