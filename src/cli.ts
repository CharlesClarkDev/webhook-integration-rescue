import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from './config.js';
import { EventProcessor, DeterministicCrm } from './processor.js';
import { EventStore } from './store.js';

const command = process.argv[2];
const eventId = process.argv[3];
if (command !== 'retry-dead-letter' || !eventId) {
  console.error('Usage: npm run retry-dead-letter -- <event-id>');
  process.exitCode = 2;
} else {
  const config = loadConfig();
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true });
  const store = new EventStore(config.databasePath);
  const before = store.get(eventId);
  if (!before || before.status !== 'dead_letter') {
    console.error('Event not found or not in dead-letter status.');
    process.exitCode = 1;
  } else {
    store.retryDeadLetter(eventId, Date.now());
    const processor = new EventProcessor(store, new DeterministicCrm(), { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs });
    processor.runDue(Date.now());
    console.log(`Manual retry requested for event ${eventId}; current status: ${store.get(eventId)?.status}.`);
  }
  store.close();
}
