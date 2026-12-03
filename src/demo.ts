import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { createApplication } from './app.js';
import type { Config } from './config.js';
import { EventProcessor, DeterministicCrm } from './processor.js';
import { signBody } from './signature.js';
import { EventStore } from './store.js';

process.env.LOG_LEVEL ??= 'silent';

const secret = 'demo-only-secret-do-not-reuse';
const baseTime = 1_800_000_000_000;
const dir = mkdtempSync(join(tmpdir(), 'webhook-rescue-'));
const dbPath = join(dir, 'demo.db');
const config: Config = { port: 3000, webhookSecret: secret, databasePath: dbPath, toleranceSeconds: 300, maxAttempts: 3, retryBaseDelayMs: 1000 };
const store = new EventStore(dbPath);
const crm = new DeterministicCrm();
const processor = new EventProcessor(store, crm, { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs });
const app = createApplication({ config, store, processor, crm, now: () => baseTime }).app;

function payload(id: string, orderId: string) {
  return { id, type: 'order.created', created_at: new Date(baseTime).toISOString(), data: { order: { id: orderId, customer_email: 'demo@example.test', total_cents: 4200, currency: 'USD', items: [{ sku: 'DEMO-1', quantity: 2 }] } } };
}
async function send(event: ReturnType<typeof payload>, timestamp = Math.floor(baseTime / 1000), signatureOverride?: string) {
  const body = Buffer.from(JSON.stringify(event));
  return request(app).post('/webhooks/orders').send(body.toString('utf8'))
    .set('content-type', 'application/json').set('x-webhook-timestamp', String(timestamp))
    .set('x-webhook-signature', signatureOverride ?? signBody(body, String(timestamp), secret));
}
function line(label: string, detail: string) { console.log(`  ${label.padEnd(31)} ${detail}`); }

try {
  console.log('\nWebhook Integration Rescue — local demonstration\n');
  const good = payload('evt-demo-success', 'ord-demo-success');
  const ok = await send(good);
  line('Valid event', `${ok.status} ${ok.body.status}; downstream deliveries: ${crm.deliveryCount(good.id)}`);
  const duplicate = await send(good);
  line('Same event again', `${duplicate.status} duplicate=${duplicate.body.duplicate}; deliveries: ${crm.deliveryCount(good.id)}`);
  const invalid = await send(payload('evt-demo-invalid', 'ord-invalid'), undefined, '0'.repeat(64));
  line('Invalid signature', `${invalid.status} ${invalid.body.error}`);
  const stale = await send(payload('evt-demo-stale', 'ord-stale'), Math.floor(baseTime / 1000) - 301);
  line('Stale signed request', `${stale.status} ${stale.body.error}`);

  const transient = payload('evt-demo-transient', 'ord-demo-transient');
  crm.configure('ord-demo-transient', [{ kind: 'transient_failure', message: 'Simulated temporary CRM outage.' }, { kind: 'success' }]);
  const transientResponse = await send(transient);
  const initialAttempt = store.get(transient.id)?.attempts ?? 0;
  processor.runDue(baseTime + config.retryBaseDelayMs + 1);
  line('Transient then recovery', `${transientResponse.status}; attempts ${initialAttempt} → ${store.get(transient.id)?.attempts}; ${store.get(transient.id)?.status}`);

  const permanent = payload('evt-demo-permanent', 'ord-demo-permanent');
  crm.configure('ord-demo-permanent', [{ kind: 'permanent_failure', message: 'Simulated invalid CRM account.' }, { kind: 'success' }]);
  await send(permanent);
  line('Permanent failure', `${store.get(permanent.id)?.status}; attempts ${store.get(permanent.id)?.attempts}`);
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'retry-dead-letter', permanent.id], {
    cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, WEBHOOK_SECRET: secret, DATABASE_PATH: dbPath },
  });
  if (cli.status !== 0) throw new Error(`Manual retry command failed: ${cli.stderr}`);
  line('Manual CLI retry', cli.stdout.trim());
  line('After manual retry', `${store.get(permanent.id)?.status}; attempts ${store.get(permanent.id)?.attempts}`);
  console.log('\nAll scenarios completed with an isolated temporary SQLite database.\n');
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
