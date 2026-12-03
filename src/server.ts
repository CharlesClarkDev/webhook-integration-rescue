import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from './config.js';
import { createApplication } from './app.js';
import { EventProcessor, DeterministicCrm } from './processor.js';
import { EventStore } from './store.js';

const config = loadConfig();
if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true });
const store = new EventStore(config.databasePath);
const crm = new DeterministicCrm();
const processor = new EventProcessor(store, crm, { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs });
const { app, logger } = createApplication({ config, store, processor, crm });
const server = app.listen(config.port, () => logger.info({ port: config.port }, 'Webhook receiver listening.'));
const poller = setInterval(() => processor.runDue(Date.now()), 250);
poller.unref();

function shutdown(signal: string): void {
  logger.info({ signal }, 'Shutting down.');
  clearInterval(poller);
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
