import type { Logger } from 'pino';
import type { OrderEvent } from './events.js';
import { createSafeLogger } from './logging.js';
import { EventStore } from './store.js';

export type Outcome = { kind: 'success' } | { kind: 'transient_failure'; message: string } | { kind: 'permanent_failure'; message: string };
export interface DownstreamService { deliver(event: OrderEvent, attempt: number): Outcome; }

export class DeterministicCrm implements DownstreamService {
  private readonly plans = new Map<string, Outcome[]>();
  private readonly delivered = new Set<string>();
  configure(orderId: string, outcomes: Outcome[]): void { this.plans.set(orderId, [...outcomes]); }
  deliver(event: OrderEvent): Outcome {
    const plan = this.plans.get(event.order.orderId) ?? [{ kind: 'success' as const }];
    const outcome = plan.length > 1 ? plan.shift()! : plan[0]!;
    if (outcome.kind === 'success') this.delivered.add(event.eventId);
    return outcome;
  }
  deliveryCount(eventId: string): number { return this.delivered.has(eventId) ? 1 : 0; }
}

export class EventProcessor {
  constructor(
    private readonly store: EventStore,
    private readonly downstream: DownstreamService,
    private readonly options: { maxAttempts: number; retryBaseDelayMs: number },
    private readonly logger: Logger = createSafeLogger(),
  ) {}

  runDue(now: number): number {
    let rows;
    try {
      rows = this.store.due(now);
    } catch {
      this.logger.error({ category: 'due_event_lookup_failed' }, 'Due events could not be loaded.');
      return 0;
    }

    let processed = 0;
    for (const row of rows) {
      try {
        if (row.cycleAttempts >= this.options.maxAttempts) {
          if (row.status === 'processing') this.store.deadLetterInterrupted(row.eventId, now);
          else this.store.deadLetterWithoutAttempt(row.eventId, now);
          processed += 1;
          continue;
        }

        const attempt = this.store.beginAttempt(row.eventId, now);
        let outcome: Outcome['kind'];
        try {
          outcome = this.downstream.deliver(JSON.parse(row.eventJson) as OrderEvent, attempt.attemptNumber).kind;
        } catch {
          outcome = 'transient_failure';
          this.logger.warn({ eventId: row.eventId, category: 'downstream_exception' }, 'Downstream delivery raised an exception.');
        }

        const message = safeAttemptMessage(outcome);
        if (outcome === 'success') {
          this.store.finishAttempt({ eventId: row.eventId, attemptNumber: attempt.attemptNumber, outcome, message, status: 'succeeded', nextAttemptAt: null, now });
        } else if (outcome === 'permanent_failure' || attempt.cycleAttemptNumber >= this.options.maxAttempts) {
          this.store.finishAttempt({ eventId: row.eventId, attemptNumber: attempt.attemptNumber, outcome, message, status: 'dead_letter', nextAttemptAt: null, now });
        } else {
          const delay = this.options.retryBaseDelayMs * (2 ** (attempt.cycleAttemptNumber - 1));
          this.store.finishAttempt({ eventId: row.eventId, attemptNumber: attempt.attemptNumber, outcome, message, status: 'retrying', nextAttemptAt: now + delay, now });
        }
        processed += 1;
      } catch {
        this.logger.error({ eventId: row.eventId, category: 'event_store_operation_failed' }, 'Event processing state could not be saved.');
      }
    }
    return processed;
  }
}

function safeAttemptMessage(outcome: Outcome['kind']): string {
  switch (outcome) {
    case 'success': return 'Delivered to simulated CRM.';
    case 'transient_failure': return 'Downstream reported a transient failure.';
    case 'permanent_failure': return 'Downstream reported a permanent failure.';
  }
}
