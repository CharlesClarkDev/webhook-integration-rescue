# Implementation plan

1. Establish a minimal Node 22 / TypeScript / Express application with SQLite event persistence, focused validation, structured logging, and a deterministic simulated downstream service.
2. Implement raw-body HMAC and timestamp verification, normalization, durable idempotency and attempt history, exponential retry scheduling, dead-lettering, safe local manual retry, and health/readiness routes.
3. Add deterministic CLI demo scenarios, Vitest/Supertest unit and integration tests, production Docker packaging, GitHub Actions CI, and client-facing project documentation.
4. Install from the lockfile and run lint, typecheck, tests, production build, demo, and npm audit. Build/smoke-test the container if Docker is available.
5. Review repository contents for secrets/personal data, inspect the complete diff, run `git diff --check`, confirm branch/author/no remote, and create one local initial commit if all required checks pass.

# Project specification

## Identity and boundary

Webhook Integration Rescue is an original demonstration project and technical case study for the CharlesClarkDev freelance portfolio. It is not client work. All provider data and downstream behavior are fake and local. Do not create a remote or publish/push this repository.

## Runtime and structure

Use the installed Node.js 22.23.5 runtime with npm, strict TypeScript, Express, SQLite durable storage, Zod, Pino, Vitest, and Supertest. Keep production dependencies small and use deterministic database initialization. The HTTP server and CLI share application services and are independently testable.

## Functional contract

`POST /webhooks/orders` authenticates an exact raw JSON body with timestamped HMAC-SHA256, constant-time comparison, and a documented replay tolerance. It enforces a bounded body size, validates provider input, requires an event ID, normalizes safe internal order-event data, and avoids logging secrets or complete payloads. SQLite provides unique event IDs, processing state, and durable attempt records. Repeated events receive an accepted duplicate response without reprocessing. A simulated downstream adapter supports deterministic success, transient, and permanent outcomes; bounded exponential retries terminate in dead-letter state. A local CLI retries dead letters safely. `/health` reports liveness and `/ready` confirms required configuration and SQLite access.

## Acceptance and handoff

The `npm run demo` script presents, in a controlled local run, successful processing, duplicate suppression, invalid signature rejection, stale replay rejection, transient retry recovery, permanent-failure dead lettering, and manual retry. Tests cover security, schema/normalization, idempotency, persistence, retry and DLQ workflows, operational endpoints, and redaction. Documentation includes architecture, security, limitations, a clearly disclosed case study, portfolio draft, and reproducible commands. Required checks: `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run demo`, `npm audit --omit=dev`; Docker build and smoke test when available.

## Decisions to document

Keep this compact and single-process. SQLite is appropriate for a local, understandable demonstration, while production multi-instance delivery would need a shared queue/worker and operational database. Keep retries deterministic and expose no unauthenticated production diagnostics. Manual retry is a local operator action, not an HTTP endpoint.
