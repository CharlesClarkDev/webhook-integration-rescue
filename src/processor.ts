import type { OrderEvent } from './events.js';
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
  ) {}

  runDue(now: number): number {
    let processed = 0;
    for (const row of this.store.due(now)) {
      const event = JSON.parse(row.eventJson) as OrderEvent;
      const attempt = row.attempts + 1;
      this.store.setResult(row.eventId, 'processing', attempt, null, now);
      const result = this.downstream.deliver(event, attempt);
      this.store.addAttempt(row.eventId, attempt, result.kind, result.kind === 'success' ? 'Delivered to simulated CRM.' : result.message, now);
      if (result.kind === 'success') {
        this.store.setResult(row.eventId, 'succeeded', attempt, null, now);
      } else if (result.kind === 'permanent_failure' || attempt >= this.options.maxAttempts) {
        this.store.setResult(row.eventId, 'dead_letter', attempt, null, now);
      } else {
        const delay = this.options.retryBaseDelayMs * (2 ** (attempt - 1));
        this.store.setResult(row.eventId, 'retrying', attempt, now + delay, now);
      }
      processed += 1;
    }
    return processed;
  }
}
