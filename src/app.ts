import express, { type Request, type Response, type NextFunction } from 'express';
import { createSafeLogger } from './logging.js';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import { normalizeOrder, providerOrderSchema } from './events.js';
import { EventProcessor, DeterministicCrm } from './processor.js';
import { verifySignature } from './signature.js';
import { EventStore } from './store.js';

export function createApplication(options: { config: Config; store: EventStore; processor: EventProcessor; crm: DeterministicCrm; now?: () => number }) {
  const { config, store, processor, crm } = options;
  const now = options.now ?? (() => Date.now());
  const logger = createSafeLogger();
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  app.get('/ready', (_req, res) => {
    try { store.check(); return res.status(200).json({ status: 'ready', checks: { configuration: 'ok', database: 'ok' } }); }
    catch { return res.status(503).json({ status: 'not_ready', checks: { configuration: 'ok', database: 'unavailable' } }); }
  });

  app.post('/webhooks/orders', express.raw({ type: 'application/json', limit: '64kb' }), (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Expected an application/json request body.' });
    const verified = verifySignature({
      rawBody: req.body, timestampHeader: req.header('x-webhook-timestamp'),
      signatureHeader: req.header('x-webhook-signature'), secret: config.webhookSecret,
      nowSeconds: Math.floor(now() / 1000), toleranceSeconds: config.toleranceSeconds,
    });
    if (!verified.ok) {
      const status = verified.reason === 'stale' ? 401 : 401;
      logger.warn({ reason: verified.reason }, 'Webhook authentication rejected.');
      return res.status(status).json({ error: verified.reason === 'stale' ? 'Webhook timestamp is outside the allowed window.' : 'Webhook authentication failed.' });
    }
    let decoded: unknown;
    try { decoded = JSON.parse(req.body.toString('utf8')); }
    catch { return res.status(400).json({ error: 'Request body must contain valid JSON.' }); }
    const parsed = providerOrderSchema.safeParse(decoded);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Payload validation failed.', details: safeIssues(parsed.error) });
    }
    const event = normalizeOrder(parsed.data);
    try {
      const accepted = store.accept(event, now());
      if (!accepted) return res.status(200).json({ accepted: true, duplicate: true, eventId: event.eventId });
      processor.runDue(now());
      const stored = store.get(event.eventId);
      return res.status(202).json({ accepted: true, duplicate: false, eventId: event.eventId, status: stored?.status ?? 'queued' });
    } catch (error) {
      logger.error({ eventId: event.eventId, error: error instanceof Error ? error.name : 'unknown' }, 'Webhook persistence or processing failed.');
      return res.status(503).json({ error: 'Event could not be accepted. Retry later.' });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof Error && 'type' in err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body exceeds the 64 KB limit.' });
    if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid request.' });
    logger.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'Request failed.');
    void next;
    return res.status(400).json({ error: 'Invalid request.' });
  });
  return { app, logger, store, processor, crm };
}

function safeIssues(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 8).map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));
}
