import { z } from 'zod';

const configSchema = z.object({
  port: z.number().int().min(1).max(65535).default(3000),
  webhookSecret: z.string().min(16),
  databasePath: z.string().min(1),
  toleranceSeconds: z.number().int().positive().default(300),
  maxAttempts: z.number().int().positive().max(10).default(4),
  retryBaseDelayMs: z.number().int().positive().default(1000),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return configSchema.parse({
    port: env.PORT === undefined ? undefined : Number(env.PORT),
    webhookSecret: env.WEBHOOK_SECRET,
    databasePath: env.DATABASE_PATH ?? './data/webhooks.db',
    toleranceSeconds: env.WEBHOOK_TOLERANCE_SECONDS === undefined ? undefined : Number(env.WEBHOOK_TOLERANCE_SECONDS),
    maxAttempts: env.MAX_ATTEMPTS === undefined ? undefined : Number(env.MAX_ATTEMPTS),
    retryBaseDelayMs: env.RETRY_BASE_DELAY_MS === undefined ? undefined : Number(env.RETRY_BASE_DELAY_MS),
  });
}
