import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { Logger } from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApplication } from '../src/app.js';
import type { Config } from '../src/config.js';
import { normalizeOrder, providerOrderSchema } from '../src/events.js';
import { createSafeLogger } from '../src/logging.js';
import { DeterministicCrm, EventProcessor, type DownstreamService } from '../src/processor.js';
import { constantTimeHexEqual, signBody, verifySignature } from '../src/signature.js';
import { EventStore } from '../src/store.js';

const secret = 'test-secret-with-sufficient-length';
const privateValue = 'sensitive@example.test';
const thrownDetails = 'credential=private-token customer=sensitive@example.test';
const now = 1_800_000_000_000;
const payload = (id = 'evt-1', orderId = 'ord-1') => ({
  id,
  type: 'order.created',
  created_at: new Date(now).toISOString(),
  data: { order: { id: orderId, customer_email: privateValue, total_cents: 1200, currency: 'USD', items: [{ sku: 'SKU-1', quantity: 1 }] } },
});
const dirs: string[] = [];

function captureLogger() {
  let output = '';
  const destination = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
  const logger = createSafeLogger({ level: 'info', destination });
  return { logger, output: () => output };
}

function setup(options: { downstream?: DownstreamService; logger?: Logger } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-test-'));
  dirs.push(dir);
  const config: Config = { port: 3000, webhookSecret: secret, databasePath: join(dir, 'db.sqlite'), toleranceSeconds: 300, maxAttempts: 3, retryBaseDelayMs: 1000 };
  const store = new EventStore(config.databasePath);
  const crm = new DeterministicCrm();
  const logger = options.logger ?? createSafeLogger({ level: 'silent' });
  const processor = new EventProcessor(store, options.downstream ?? crm, { maxAttempts: config.maxAttempts, retryBaseDelayMs: config.retryBaseDelayMs }, logger);
  const app = createApplication({ config, store, processor, crm, now: () => now, logger }).app;
  return { config, store, crm, processor, app, logger };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function post(app: ReturnType<typeof setup>['app'], body: unknown, timestamp = Math.floor(now / 1000), signature?: string) {
  const raw = Buffer.from(JSON.stringify(body));
  return request(app).post('/webhooks/orders').send(raw.toString('utf8'))
    .set('content-type', 'application/json')
    .set('x-webhook-timestamp', String(timestamp))
    .set('x-webhook-signature', signature ?? signBody(raw, String(timestamp), secret));
}

describe('signature verification', () => {
  it('signs exact raw bytes with timestamp and verifies valid signatures', () => {
    const raw = Buffer.from('{"x":1}');
    const timestamp = String(Math.floor(now / 1000));
    const signature = signBody(raw, timestamp, secret);
    expect(verifySignature({ rawBody: raw, timestampHeader: timestamp, signatureHeader: signature, secret, nowSeconds: Number(timestamp), toleranceSeconds: 300 })).toEqual({ ok: true });
    expect(verifySignature({ rawBody: Buffer.from('{ "x":1}'), timestampHeader: timestamp, signatureHeader: signature, secret, nowSeconds: Number(timestamp), toleranceSeconds: 300 }).ok).toBe(false);
  });

  it('rejects malformed, unequal length, and unequal signatures through constant-time helper', () => {
    expect(constantTimeHexEqual('a'.repeat(64), 'a'.repeat(63))).toBe(false);
    expect(constantTimeHexEqual('z'.repeat(64), 'a'.repeat(64))).toBe(false);
    expect(constantTimeHexEqual('a'.repeat(64), 'b'.repeat(64))).toBe(false);
  });

  it('enforces the replay window', () => {
    const timestamp = String(Math.floor(now / 1000) - 301);
    const raw = Buffer.from('{}');
    expect(verifySignature({ rawBody: raw, timestampHeader: timestamp, signatureHeader: signBody(raw, timestamp, secret), secret, nowSeconds: Math.floor(now / 1000), toleranceSeconds: 300 })).toEqual({ ok: false, reason: 'stale' });
  });
});

describe('validation and normalization', () => {
  it('validates provider payload and normalizes an internal event', () => {
    const parsed = providerOrderSchema.parse(payload());
    expect(normalizeOrder(parsed)).toEqual({ eventId: 'evt-1', eventType: 'order.created', occurredAt: new Date(now).toISOString(), order: { orderId: 'ord-1', customerEmail: privateValue, totalCents: 1200, currency: 'USD', items: [{ sku: 'SKU-1', quantity: 1 }] } });
    expect(providerOrderSchema.safeParse({ ...payload(), data: { order: { ...payload().data.order, total_cents: -1 } } }).success).toBe(false);
  });
});

describe('webhook delivery lifecycle', () => {
  it('accepts identical event retries without duplicate downstream processing', async () => {
    const s = setup();
    const first = await post(s.app, payload());
    const duplicate = await post(s.app, payload());
    expect(first.status).toBe(202);
    expect(first.body.status).toBe('succeeded');
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    expect(s.crm.deliveryCount('evt-1')).toBe(1);
  });

  it('rejects event ID reuse with different normalized content without leaking payload data', async () => {
    const captured = captureLogger();
    const s = setup({ logger: captured.logger });
    const first = await post(s.app, payload());
    const changed = payload();
    changed.data.order.total_cents = 9900;
    changed.data.order.customer_email = 'different-private@example.test';
    const conflict = await post(s.app, changed);

    expect(first.status).toBe(202);
    expect(conflict.status).toBe(409);
    expect(JSON.stringify(conflict.body)).not.toContain('different-private@example.test');
    expect(s.store.get('evt-1')?.eventJson).toContain(privateValue);
    expect(s.crm.deliveryCount('evt-1')).toBe(1);
    expect(captured.output()).toContain('event_id_payload_conflict');
    expect(captured.output()).toContain('evt-1');
    expect(captured.output()).not.toContain('different-private@example.test');
  });

  it('rejects signature and stale timestamp without leaking the payload', async () => {
    const s = setup();
    const bad = await post(s.app, payload(), Math.floor(now / 1000), '0'.repeat(64));
    expect(bad.status).toBe(401);
    expect(JSON.stringify(bad.body)).not.toContain(privateValue);
    const stale = await post(s.app, payload(), Math.floor(now / 1000) - 301);
    expect(stale.status).toBe(401);
  });

  it('rejects invalid schema with bounded non-sensitive validation detail', async () => {
    const s = setup();
    const invalidPayload = { ...payload(), data: { order: { ...payload().data.order, total_cents: -1 } } };
    const response = await post(s.app, invalidPayload);
    expect(response.status).toBe(400);
    expect(response.body.details.length).toBeGreaterThan(0);
    expect(JSON.stringify(response.body)).not.toContain(privateValue);
  });

  it('retries transient failures with exponential scheduling, then succeeds', async () => {
    const s = setup();
    s.crm.configure('ord-1', [{ kind: 'transient_failure', message: 'Temporary outage.' }, { kind: 'success' }]);
    await post(s.app, payload());
    expect(s.store.get('evt-1')?.status).toBe('retrying');
    expect(s.store.get('evt-1')?.cycleAttempts).toBe(1);
    expect(s.store.get('evt-1')?.totalAttempts).toBe(1);
    expect(s.store.get('evt-1')?.nextAttemptAt).toBe(now + 1000);
    expect(s.processor.runDue(now + 999)).toBe(0);
    expect(s.processor.runDue(now + 1000)).toBe(1);
    expect(s.store.get('evt-1')?.status).toBe('succeeded');
    expect(s.store.attempts('evt-1').map((attempt) => attempt.attemptNumber)).toEqual([1, 2]);
  });

  it('preserves globally monotonic history when a permanent failure is manually retried', async () => {
    const s = setup();
    s.crm.configure('ord-1', [{ kind: 'permanent_failure', message: 'Invalid account.' }, { kind: 'success' }]);
    await post(s.app, payload());
    expect(s.store.get('evt-1')?.status).toBe('dead_letter');
    expect(s.store.attempts('evt-1').map((attempt) => attempt.attemptNumber)).toEqual([1]);

    expect(s.store.retryDeadLetter('evt-1', now)).toBe(true);
    expect(s.processor.runDue(now)).toBe(1);
    const current = s.store.get('evt-1');
    const history = s.store.attempts('evt-1');
    expect(current?.status).toBe('succeeded');
    expect(current?.cycleNumber).toBe(2);
    expect(current?.cycleAttempts).toBe(1);
    expect(current?.totalAttempts).toBe(2);
    expect(history.map((attempt) => [attempt.attemptNumber, attempt.cycleNumber, attempt.cycleAttemptNumber])).toEqual([[1, 1, 1], [2, 2, 1]]);
    expect(history[0]?.outcome).toBe('permanent_failure');
    expect(history[0]?.message).toContain('permanent failure');
  });

  it('gives a manually requeued exhausted event a fresh bounded retry allowance', async () => {
    const s = setup();
    s.crm.configure('ord-1', [{ kind: 'transient_failure', message: 'Temporary outage.' }]);
    await post(s.app, payload());
    s.processor.runDue(now + 1000);
    s.processor.runDue(now + 3000);
    expect(s.store.get('evt-1')?.status).toBe('dead_letter');
    expect(s.store.get('evt-1')?.cycleAttempts).toBe(3);
    expect(s.store.get('evt-1')?.totalAttempts).toBe(3);

    expect(s.store.retryDeadLetter('evt-1', now + 3001)).toBe(true);
    s.processor.runDue(now + 3001);
    s.processor.runDue(now + 5001);
    s.processor.runDue(now + 9001);
    const current = s.store.get('evt-1');
    const history = s.store.attempts('evt-1');
    expect(current?.status).toBe('dead_letter');
    expect(current?.cycleNumber).toBe(2);
    expect(current?.cycleAttempts).toBe(3);
    expect(current?.totalAttempts).toBe(6);
    expect(history.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(history.map((attempt) => attempt.cycleNumber)).toEqual([1, 1, 1, 2, 2, 2]);
  });

  it('rejects manual retry unless the event is dead-lettered', async () => {
    const s = setup();
    await post(s.app, payload('evt-success', 'ord-success'));
    s.crm.configure('ord-pending', [{ kind: 'transient_failure', message: 'Temporary outage.' }]);
    await post(s.app, payload('evt-pending', 'ord-pending'));
    expect(s.store.retryDeadLetter('evt-success', now)).toBe(false);
    expect(s.store.retryDeadLetter('evt-pending', now)).toBe(false);
    expect(s.store.get('evt-success')?.status).toBe('succeeded');
    expect(s.store.get('evt-pending')?.status).toBe('retrying');
  });

  it('recovers an interrupted attempt without losing its history', () => {
    const s = setup();
    const event = normalizeOrder(providerOrderSchema.parse(payload()));
    s.store.accept(event, now);
    s.store.beginAttempt(event.eventId, now);
    expect(s.processor.runDue(now)).toBe(1);
    expect(s.store.get(event.eventId)?.status).toBe('succeeded');
    expect(s.store.attempts(event.eventId).map((attempt) => [attempt.attemptNumber, attempt.outcome])).toEqual([[1, 'interrupted'], [2, 'success']]);
  });

  it('moves a transient event to dead letter after the configured cycle limit', async () => {
    const s = setup();
    s.crm.configure('ord-1', [{ kind: 'transient_failure', message: 'Still down.' }]);
    await post(s.app, payload());
    s.processor.runDue(now + 1000);
    s.processor.runDue(now + 3000);
    expect(s.store.get('evt-1')?.status).toBe('dead_letter');
    expect(s.store.get('evt-1')?.cycleAttempts).toBe(3);
    expect(s.store.get('evt-1')?.totalAttempts).toBe(3);
  });
});

describe('downstream exception handling', () => {
  it('records a sanitized transient result and succeeds on retry', async () => {
    let calls = 0;
    const downstream: DownstreamService = {
      deliver: () => {
        calls += 1;
        if (calls === 1) throw new Error(thrownDetails);
        return { kind: 'success' };
      },
    };
    const captured = captureLogger();
    const s = setup({ downstream, logger: captured.logger });
    const response = await post(s.app, payload());
    const firstAttempt = s.store.attempts('evt-1')[0];
    expect(response.status).toBe(202);
    expect(JSON.stringify(response.body)).not.toContain('private-token');
    expect(JSON.stringify(response.body)).not.toContain(privateValue);
    expect(firstAttempt?.outcome).toBe('transient_failure');
    expect(firstAttempt?.message).toBe('Downstream reported a transient failure.');
    expect(firstAttempt?.message).not.toContain('private-token');
    expect(captured.output()).not.toContain('private-token');
    expect(captured.output()).not.toContain(privateValue);

    s.processor.runDue(now + 1000);
    expect(s.store.get('evt-1')?.status).toBe('succeeded');
    expect(s.store.get('evt-1')?.totalAttempts).toBe(2);
  });

  it('continues to later due events after one downstream event throws', () => {
    const downstream: DownstreamService = {
      deliver: (event) => {
        if (event.order.orderId === 'ord-first') throw new Error(thrownDetails);
        return { kind: 'success' };
      },
    };
    const s = setup({ downstream });
    s.store.accept(normalizeOrder(providerOrderSchema.parse(payload('evt-first', 'ord-first'))), now);
    s.store.accept(normalizeOrder(providerOrderSchema.parse(payload('evt-second', 'ord-second'))), now);
    expect(s.processor.runDue(now)).toBe(2);
    expect(s.store.get('evt-first')?.status).toBe('retrying');
    expect(s.store.get('evt-second')?.status).toBe('succeeded');
  });

  it('continues to later events when saving one event attempt fails', () => {
    const captured = captureLogger();
    const s = setup({ logger: captured.logger });
    s.store.accept(normalizeOrder(providerOrderSchema.parse(payload('evt-first', 'ord-first'))), now);
    s.store.accept(normalizeOrder(providerOrderSchema.parse(payload('evt-second', 'ord-second'))), now);
    const beginAttempt = s.store.beginAttempt.bind(s.store);
    s.store.beginAttempt = (eventId, at) => {
      if (eventId === 'evt-first') throw new Error(thrownDetails);
      return beginAttempt(eventId, at);
    };

    expect(s.processor.runDue(now)).toBe(1);
    expect(s.store.get('evt-first')?.status).toBe('queued');
    expect(s.store.get('evt-second')?.status).toBe('succeeded');
    expect(captured.output()).toContain('event_store_operation_failed');
    expect(captured.output()).not.toContain('private-token');
  });

  it('handles store lookup errors without throwing or logging exception details', () => {
    const captured = captureLogger();
    const s = setup({ logger: captured.logger });
    s.store.due = () => { throw new Error(thrownDetails); };
    expect(s.processor.runDue(now)).toBe(0);
    expect(captured.output()).toContain('due_event_lookup_failed');
    expect(captured.output()).not.toContain('private-token');
    expect(captured.output()).not.toContain(privateValue);
  });
});

describe('operations and logging', () => {
  it('reports liveness and database readiness without secrets', async () => {
    const s = setup();
    const health = await request(s.app).get('/health');
    const ready = await request(s.app).get('/ready');
    expect(health.body).toEqual({ status: 'ok' });
    expect(ready.status).toBe(200);
    expect(JSON.stringify(ready.body)).not.toContain(secret);
  });

  it('reports not ready when SQLite is unavailable', async () => {
    const s = setup();
    s.store.close();
    const ready = await request(s.app).get('/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.checks.database).toBe('unavailable');
  });

  it('returns a body limit error', async () => {
    const s = setup();
    const response = await request(s.app).post('/webhooks/orders').set('content-type', 'application/json').send('x'.repeat(66_000));
    expect(response.status).toBe(413);
  });

  it('redacts secrets and customer fields from structured output', () => {
    const captured = captureLogger();
    captured.logger.info({ webhookSecret: secret, customerEmail: privateValue, req: { headers: { authorization: 'Bearer private-token', 'x-webhook-signature': 'signature-value' } } }, 'redaction check');
    expect(captured.output()).not.toContain(secret);
    expect(captured.output()).not.toContain(privateValue);
    expect(captured.output()).not.toContain('private-token');
    expect(captured.output()).not.toContain('signature-value');
    expect(captured.output()).toContain('[Redacted]');
  });
});
