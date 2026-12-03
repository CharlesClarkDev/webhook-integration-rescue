# Webhook Integration Rescue

> **Original demonstration project.** This is a technical case study built with fake provider events and a simulated downstream service. It is not client work and has not been deployed for a real business.

## Protect orders from unreliable webhook delivery

Webhook failures can leave order systems out of sync: a broken signature check can block legitimate events, payload changes can break parsing, provider retries can create duplicate records, and downstream outages can lose updates when retry handling is weak. This project demonstrates a bounded repair: authenticate and validate incoming order events, store them durably, deliver them with controlled retries, and make failures visible for safe operator follow-up.

## What this demonstrates

- Timestamped HMAC-SHA256 verification over the exact raw body, constant-time digest comparison, and a five-minute replay window.
- Strict payload validation and normalization into a small internal event shape.
- SQLite-backed event identity, processing state, and durable attempt history.
- Identical event retries are accepted without duplicate downstream processing; reuse of an event ID for different normalized content returns a conflict.
- A deterministic fake CRM with success, transient, and permanent outcomes; exponential retry scheduling; and terminal dead-letter handling.
- Globally monotonic attempt numbers, per-cycle retry limits, and a local CLI path that starts a fresh bounded retry cycle for dead-lettered events.
- Per-event containment for downstream exceptions and safe handling of persistence failures.
- Bounded error responses, redacted structured logs, readiness checks, and automated tests.

## Architecture

```mermaid
flowchart LR
    Provider[Order provider] -->|raw body + timestamp + HMAC| API[Express receiver]
    API --> Auth[Signature and replay checks]
    Auth --> Schema[Zod validation and normalization]
    Schema --> Store[(SQLite events and attempts)]
    Store --> Worker[In-process retry poller]
    Worker --> CRM[Deterministic simulated CRM]
    Worker --> Store
    Operator[Local CLI] -->|retry dead letter| Store
```

The receiver makes the first delivery attempt after durable acceptance. Later attempts are picked up by a small in-process poller. The single-process design keeps the demonstration easy to inspect; it does not provide distributed worker coordination.

An identical normalized event ID and payload is treated as a provider retry. If an event ID arrives with different normalized content, the receiver returns HTTP 409 and does not process that payload. This distinguishes safe delivery retries from a provider identity collision or changed event body.

Attempt numbers increase for the full event history. Each attempt also records its retry cycle and its number within that cycle. The normal maximum applies per cycle; a dead-letter retry starts a new cycle without removing or renumbering prior history. The local CLI reports both cycle attempts and total attempts.

## Quick start

Requirements: Node.js 22.23.5 and npm.

```bash
npm ci
cp .env.example .env
# Replace the placeholder with a local random secret of at least 16 characters.
npm run dev
```

In another terminal, check the service:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

`POST /webhooks/orders` expects `application/json`, `x-webhook-timestamp` (Unix seconds), and `x-webhook-signature` (64-character hex HMAC). The signed message is `<timestamp>.<exact raw body bytes>`. Requests are limited to 64 KB.

## Deterministic demonstration

```bash
npm run demo
```

The command uses an isolated temporary SQLite database and deterministic timestamps. It shows a successful event, duplicate suppression, invalid signature rejection, stale request rejection, transient failure recovery, permanent failure dead-lettering, and the local manual retry command. No real accounts or external services are contacted.

Expected output includes these scenario labels:

- Valid event
- Same event again
- Invalid signature
- Stale signed request
- Transient then recovery
- Permanent failure
- Manual CLI retry

## Tests and quality checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run demo
npm audit --omit=dev
```

Vitest and Supertest cover signature checking, replay protection, payload validation and normalization, identical duplicate and conflicting-ID behavior, monotonic attempt history, per-cycle retry allowances, downstream exception containment, store failures, health/readiness, request size limits, and non-disclosure. CI runs the Node checks, builds the Docker image, and smoke-tests health and readiness using a fake CI-only secret; it does not publish the image.

## Security controls

- The raw request bytes are signed before parsing; a timestamp is covered by the MAC.
- Signature digest comparison uses Node's constant-time comparison after strict hex/length checks.
- The request body has a 64 KB cap and the schema rejects unknown fields.
- Event IDs have a database uniqueness constraint.
- Logs contain event IDs and failure categories only, not request bodies, signatures, secrets, or customer fields.
- Error responses avoid echoing payload values. `/health` and `/ready` reveal only basic service status.
- The manual retry command is local. There is no unauthenticated diagnostic endpoint exposing event data.

## Limitations and production considerations

This is a compact demonstration, not a drop-in production service. The sample provider contract, signature headers, event type, tolerance, and limits must be checked against a real provider. A single process polls SQLite and is not safe for horizontal worker scaling. Delivery is at least once across a process crash between a downstream side effect and its saved result, so a real downstream integration must accept the event ID as an idempotency key. Production use should assess a shared transactional database or queue, worker leases, provider-specific replay/idempotency policy, authenticated operator access, alerting and retention, secret rotation, deployment hardening, load behavior, and recovery procedures. SQLite data is local and the demo CRM is in-memory; the fake CRM's scenario plans are not persisted. Retry delays are configurable, and a production service would need jitter and operational tuning.

## Repository structure

```text
src/                 HTTP app, signature, validation, persistence, processor, CLI, demo
test/                Unit and integration tests
docs/                Case study, architecture, and security notes
.github/workflows/    Continuous integration
Dockerfile            Multi-stage production image
PLAN.md               Project specification
PORTFOLIO.md          Draft portfolio entry
```

See [the case study](docs/CASE_STUDY.md), [architecture](docs/ARCHITECTURE.md), [security notes](docs/SECURITY.md), and [portfolio draft](PORTFOLIO.md).
