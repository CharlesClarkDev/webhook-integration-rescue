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
  try {
    const before = store.get(eventId);
    if (!before || !store.retryDeadLetter(eventId, Date.now())) {
      console.error('Event not found or not in dead-letter status.');
      process.exitCode = 1;
    } else {
      const processor = new EventProcessor(store, new DeterministicCrm(), { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs });
      processor.runDue(Date.now());
      const current = store.get(eventId);
      const attempts = store.attempts(eventId).map((attempt) => attempt.attemptNumber).join(', ');
      console.log(`Manual retry event ${eventId}: status ${current?.status}; cycle ${current?.cycleNumber}; cycle attempts ${current?.cycleAttempts}/${config.maxAttempts}; total attempts ${current?.totalAttempts}; history [${attempts}].`);
    }
  } catch {
    console.error('Manual retry could not be completed.');
    process.exitCode = 1;
  } finally {
    store.close();
  }
}
