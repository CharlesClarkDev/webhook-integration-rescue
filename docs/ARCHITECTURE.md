# Architecture

This original demonstration project uses a small HTTP boundary, a durable event table, and a deterministic simulated downstream service.

## Request path

1. Express accepts at most 64 KB as raw bytes for `application/json`.
2. The service verifies a timestamped HMAC-SHA256 over `<timestamp>.<raw bytes>`, with a 300-second default tolerance.
3. The JSON is validated using a strict Zod schema and normalized into the internal `OrderEvent` shape.
4. SQLite inserts the normalized event under a unique provider event ID before processing.
5. An identical ID and normalized payload returns HTTP 200 as an accepted duplicate. The same ID with different normalized content returns HTTP 409, does not replace the stored event, and is not processed.
6. The first attempt runs after durable acceptance. Later retry work is selected by the in-process poller using durable `next_attempt_at` values.

## Event identity

The stored normalized JSON is compared with a new normalized event when the unique ID already exists. Matching content means a provider is retrying the same delivery; the service acknowledges it without repeating downstream work. Different content under the same ID is a conflict because silently treating it as a duplicate could conceal an upstream identity bug or changed order data. The response and warning log reveal no customer or payload fields.

## Persistence and retry cycles

SQLite initialization creates `events` and `attempts` tables deterministically. Each event stores:

- `total_attempts`: number of attempts across all retry cycles;
- `cycle_number`: starts at 1 and increments on each accepted manual dead-letter retry;
- `cycle_attempts`: attempts consumed in the active cycle;
- status and the next scheduled time.

Each attempt row has a globally increasing `attempt_number`, its `cycle_number`, its `cycle_attempt_number`, a bounded outcome, a sanitized message, and a timestamp. The attempt row is first written as in progress; if the process resumes without a recorded result, that attempt is marked interrupted and retained in history.

Retry delays use `baseDelay × 2^(cycle attempt − 1)`. Permanent failures or exhausting the configured maximum dead-letter the event for that cycle. A manual retry conditionally requeues only a dead-lettered event, increments the cycle, resets only the per-cycle counter, and preserves total count and all prior attempt rows. The configured maximum therefore applies independently to each retry cycle.

## Processing safety

The processor isolates each event's work. A thrown downstream exception is converted to a generic transient failure and recorded without its exception message or stack. A persistence error is logged using only the event ID and a fixed category; processing continues with other due rows where possible. Failure to load the due list is caught and reported safely. The server also guards each poller tick.

Delivery is at least once across a process interruption after a downstream side effect and before the result is saved. A real downstream integration should use the provider event ID as its own idempotency key.

## Operational shape and tradeoffs

`GET /health` confirms process liveness. `GET /ready` runs a SQLite check and reports configuration/database status. Neither endpoint exposes credentials or stored event content. SIGINT and SIGTERM stop the retry poller, close the HTTP listener, then close SQLite.

This implementation assumes one process owns a database file. It does not use row leases or distributed locks. A real multi-instance deployment should use shared durable infrastructure and explicit worker coordination.
