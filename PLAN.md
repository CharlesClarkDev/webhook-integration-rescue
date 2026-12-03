# Project specification

Webhook Integration Rescue is an original demonstration project and technical case study for the CharlesClarkDev freelance portfolio. It is not client work. All provider data and downstream behavior are fake and local.

## Runtime and components

The project uses Node.js 22, TypeScript, Express, SQLite, Zod, Pino, Vitest, and Supertest. The HTTP receiver, durable event store, retry processor, local operator CLI, and deterministic demonstration share a small application boundary.

## Event contract

`POST /webhooks/orders` verifies a timestamped HMAC-SHA256 over the exact raw body, validates the provider payload, and normalizes it into an internal order event. Event IDs are unique. An identical normalized retry is accepted without reprocessing; reuse of an ID with different normalized content is rejected with HTTP 409 and does not replace the stored event.

## Delivery and recovery

SQLite stores event state and an auditable attempt history. Attempt numbers increase globally for an event, while every attempt also records its retry cycle and position within that cycle. The configured retry maximum applies per cycle. Manual retry starts a new cycle only for a dead-lettered event and preserves all earlier attempt records. Downstream exceptions are treated as sanitized transient failures; store errors are handled without exposing exception details.

## Operations and scope

`GET /health` reports liveness and `GET /ready` confirms configuration and SQLite availability. The deterministic demo covers normal delivery, duplicates, signature and replay rejection, retry recovery, dead lettering, and manual retry. The single-process SQLite design is intended to be easy to inspect; a real multi-instance integration would require shared storage or queueing, worker coordination, provider-specific validation, and operational controls suited to that environment.
