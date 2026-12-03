import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import { createApplication } from '../src/app.js';
import type { Config } from '../src/config.js';
import { normalizeOrder, providerOrderSchema } from '../src/events.js';
import { DeterministicCrm, EventProcessor } from '../src/processor.js';
import { constantTimeHexEqual, signBody, verifySignature } from '../src/signature.js';
import { createSafeLogger } from '../src/logging.js';
import { EventStore } from '../src/store.js';

const secret = 'test-secret-with-sufficient-length';
const now = 1_800_000_000_000;
const payload = (id = 'evt-1', orderId = 'ord-1') => ({ id, type: 'order.created', created_at: new Date(now).toISOString(), data: { order: { id: orderId, customer_email: 'private@example.test', total_cents: 1200, currency: 'USD', items: [{ sku: 'SKU-1', quantity: 1 }] } } });
const dirs: string[] = [];
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-test-')); dirs.push(dir);
  const config: Config = { port: 3000, webhookSecret: secret, databasePath: join(dir, 'db.sqlite'), toleranceSeconds: 300, maxAttempts: 3, retryBaseDelayMs: 1000 };
  const store = new EventStore(config.databasePath); const crm = new DeterministicCrm();
  const processor = new EventProcessor(store, crm, { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs });
  const app = createApplication({ config, store, processor, crm, now: () => now }).app;
  return { config, store, crm, processor, app };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
async function post(app: ReturnType<typeof setup>['app'], body: unknown, timestamp = Math.floor(now / 1000), sig?: string) {
  const raw = Buffer.from(JSON.stringify(body));
  return request(app).post('/webhooks/orders').send(raw.toString('utf8')).set('content-type', 'application/json').set('x-webhook-timestamp', String(timestamp)).set('x-webhook-signature', sig ?? signBody(raw, String(timestamp), secret));
}

describe('signature verification', () => {
  it('signs exact raw bytes with timestamp and verifies valid signatures', () => {
    const raw = Buffer.from('{"x":1}'); const timestamp = String(Math.floor(now / 1000)); const signature = signBody(raw, timestamp, secret);
    expect(verifySignature({ rawBody: raw, timestampHeader: timestamp, signatureHeader: signature, secret, nowSeconds: Number(timestamp), toleranceSeconds: 300 })).toEqual({ ok: true });
    expect(verifySignature({ rawBody: Buffer.from('{ "x":1}'), timestampHeader: timestamp, signatureHeader: signature, secret, nowSeconds: Number(timestamp), toleranceSeconds: 300 }).ok).toBe(false);
  });
  it('rejects malformed, unequal length, and unequal signatures through constant-time helper', () => {
    expect(constantTimeHexEqual('a'.repeat(64), 'a'.repeat(63))).toBe(false);
    expect(constantTimeHexEqual('z'.repeat(64), 'a'.repeat(64))).toBe(false);
    expect(constantTimeHexEqual('a'.repeat(64), 'b'.repeat(64))).toBe(false);
  });
  it('enforces the replay window', () => {
    const ts = String(Math.floor(now / 1000) - 301); const raw = Buffer.from('{}');
    expect(verifySignature({ rawBody: raw, timestampHeader: ts, signatureHeader: signBody(raw, ts, secret), secret, nowSeconds: Math.floor(now / 1000), toleranceSeconds: 300 })).toEqual({ ok: false, reason: 'stale' });
  });
});

describe('validation and normalization', () => {
  it('validates provider payload and normalizes an internal event', () => {
    const parsed = providerOrderSchema.parse(payload());
    expect(normalizeOrder(parsed)).toEqual({ eventId: 'evt-1', eventType: 'order.created', occurredAt: new Date(now).toISOString(), order: { orderId: 'ord-1', customerEmail: 'private@example.test', totalCents: 1200, currency: 'USD', items: [{ sku: 'SKU-1', quantity: 1 }] } });
    expect(providerOrderSchema.safeParse({ ...payload(), data: { order: { ...payload().data.order, total_cents: -1 } } }).success).toBe(false);
  });
});

describe('webhook delivery lifecycle', () => {
  it('accepts once and suppresses duplicate downstream processing', async () => {
    const s = setup(); const first = await post(s.app, payload()); const duplicate = await post(s.app, payload());
    expect(first.status).toBe(202); expect(first.body.status).toBe('succeeded');
    expect(duplicate.status).toBe(200); expect(duplicate.body.duplicate).toBe(true); expect(s.crm.deliveryCount('evt-1')).toBe(1);
  });
  it('rejects signature and stale timestamp without leaking the payload', async () => {
    const s = setup(); const bad = await post(s.app, payload(), Math.floor(now / 1000), '0'.repeat(64));
    expect(bad.status).toBe(401); expect(JSON.stringify(bad.body)).not.toContain('private@example.test');
    const stale = await post(s.app, payload(), Math.floor(now / 1000) - 301); expect(stale.status).toBe(401);
  });
  it('rejects invalid schema with bounded non-sensitive validation detail', async () => {
    const s = setup(); const invalidPayload = { ...payload(), data: { order: { ...payload().data.order, total_cents: -1 } } };
    const response = await post(s.app, invalidPayload); expect(response.status).toBe(400); expect(response.body.details.length).toBeGreaterThan(0);
    expect(JSON.stringify(response.body)).not.toContain('private@example.test');
  });
  it('retries transient failures with exponential scheduling, then succeeds', async () => {
    const s = setup(); s.crm.configure('ord-1', [{ kind: 'transient_failure', message: 'Temporary outage.' }, { kind: 'success' }]);
    await post(s.app, payload()); expect(s.store.get('evt-1')?.status).toBe('retrying'); expect(s.store.get('evt-1')?.nextAttemptAt).toBe(now + 1000);
    expect(s.processor.runDue(now + 999)).toBe(0); expect(s.processor.runDue(now + 1000)).toBe(1);
    expect(s.store.get('evt-1')?.status).toBe('succeeded'); expect(s.store.attempts('evt-1').map((a) => a.attemptNumber)).toEqual([1, 2]);
  });
  it('dead-letters permanent failure and supports a safe manual retry', async () => {
    const s = setup(); s.crm.configure('ord-1', [{ kind: 'permanent_failure', message: 'Invalid account.' }, { kind: 'success' }]);
    await post(s.app, payload()); expect(s.store.get('evt-1')?.status).toBe('dead_letter');
    expect(s.store.retryDeadLetter('evt-1', now)).toBe(true); expect(s.processor.runDue(now)).toBe(1);
    expect(s.store.get('evt-1')?.status).toBe('succeeded'); expect(s.store.attempts('evt-1')).toHaveLength(2);
    expect(s.store.retryDeadLetter('evt-1', now)).toBe(false);
  });
  it('recovers a durable event left in processing after a restart', () => {
    const s = setup(); const event = normalizeOrder(providerOrderSchema.parse(payload()));
    s.store.accept(event, now); s.store.setResult(event.eventId, 'processing', 1, null, now);
    expect(s.processor.runDue(now)).toBe(1);
    expect(s.store.get(event.eventId)?.status).toBe('succeeded');
    expect(s.store.attempts(event.eventId)[0]?.attemptNumber).toBe(2);
  });
  it('moves a transient event to dead letter after the configured attempt limit', async () => {
    const s = setup(); s.crm.configure('ord-1', [{ kind: 'transient_failure', message: 'Still down.' }]);
    await post(s.app, payload()); s.processor.runDue(now + 1000); s.processor.runDue(now + 3000);
    expect(s.store.get('evt-1')?.status).toBe('dead_letter'); expect(s.store.get('evt-1')?.attempts).toBe(3);
  });
});

describe('operations', () => {
  it('reports liveness and database readiness without secrets', async () => {
    const s = setup(); const health = await request(s.app).get('/health'); const ready = await request(s.app).get('/ready');
    expect(health.body).toEqual({ status: 'ok' }); expect(ready.status).toBe(200); expect(JSON.stringify(ready.body)).not.toContain(secret);
  });
  it('reports not ready when SQLite is unavailable', async () => {
    const s = setup(); s.store.close();
    const ready = await request(s.app).get('/ready');
    expect(ready.status).toBe(503); expect(ready.body.checks.database).toBe('unavailable');
  });
  it('returns a body limit error', async () => {
    const s = setup(); const response = await request(s.app).post('/webhooks/orders').set('content-type', 'application/json').send('x'.repeat(66_000));
    expect(response.status).toBe(413);
  });
});


describe('log redaction', () => {
  it('redacts secret and customer fields from structured output', () => {
    let output = '';
    const destination = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
    const logger = createSafeLogger({ level: 'info', destination });
    logger.info({ webhookSecret: secret, customerEmail: 'private@example.test', req: { headers: { authorization: 'Bearer private-token', 'x-webhook-signature': 'signature-value' } } }, 'redaction check');
    expect(output).not.toContain(secret);
    expect(output).not.toContain('private@example.test');
    expect(output).not.toContain('private-token');
    expect(output).not.toContain('signature-value');
    expect(output).toContain('[Redacted]');
  });
});
