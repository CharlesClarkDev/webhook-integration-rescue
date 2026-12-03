# Architecture

This original demonstration project uses a small synchronous HTTP boundary and a durable event table. Its design favors direct inspection over distributed-system machinery.

## Request path

1. Express accepts at most 64 KB as raw bytes for `application/json`.
2. The service verifies a timestamped HMAC-SHA256 over `<timestamp>.<raw bytes>`, with a 300-second default tolerance.
3. The JSON is validated using a strict Zod schema. Unknown and malformed fields receive bounded path/message details, without echoing input values.
4. A normalized `OrderEvent` is inserted under a unique provider event ID. A duplicate returns HTTP 200 and is not processed again.
5. The first attempt runs after acceptance. Later retry work is selected by an in-process poller based on durable `next_attempt_at` values.

## Persistence and processing

SQLite initializes its schema deterministically on startup. `events` stores normalized event JSON, status, attempt count, and scheduling timestamps. `attempts` stores one outcome record per delivery try. Retry delays use `baseDelay × 2^(attempt − 1)`; permanent errors or exhausted attempts become `dead_letter`. A local CLI command conditionally resets only a dead-lettered row and performs a new attempt.

The downstream adapter is deterministic and simulated. Tests configure outcome sequences by order ID. An unconfigured event succeeds. No network request is made to a third party.

## Operational shape

`GET /health` confirms process liveness. `GET /ready` runs a SQLite check and reports configuration/database status. Neither endpoint exposes credentials or stored event content. SIGINT and SIGTERM stop the retry poller, close the HTTP listener, then close SQLite.

## Tradeoffs

This implementation assumes one process owns a database file. It does not use row claims, leases, distributed locks, or a separate job queue. A real multi-instance deployment should use shared durable infrastructure and explicit worker coordination. The API acknowledges after durable insert; a downstream attempt failure is recorded for retries rather than returned as provider failure. Events left in `processing` by a process crash are eligible for recovery at startup. Delivery is at least once across the narrow crash window after a downstream side effect and before saving its result, so a real downstream service must deduplicate using the event ID.
