import pino, { type DestinationStream, type Logger } from 'pino';

export function createSafeLogger(options: { level?: string; destination?: DestinationStream } = {}): Logger {
  return pino({
    level: options.level ?? process.env.LOG_LEVEL ?? 'info',
    base: null,
    redact: [
      'req.headers.authorization',
      'req.headers.x-webhook-signature',
      'req.headers.x-webhook-timestamp',
      'webhookSecret',
      'customerEmail',
    ],
  }, options.destination);
}
