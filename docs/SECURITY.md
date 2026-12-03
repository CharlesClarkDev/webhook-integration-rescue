# Security notes

This repository is an original local demonstration with fake data and no real integration credentials.

## Inbound authentication

The receiver signs the exact raw request bytes with HMAC-SHA256 and includes a Unix timestamp in the signed message. The default replay tolerance is 300 seconds. Hex syntax and length are checked before `timingSafeEqual`. The secret is configuration-only and must not be committed.

## Input and data handling

The body limit is 64 KB. Zod validates a strict, bounded order schema. Validation errors contain at most eight field paths and messages, never offending values. The normalized event stores customer email because the simulated order record illustrates field mapping; it is not logged or returned by operational endpoints. Production retention and encryption requirements depend on the deployment and applicable policy.

The first normalized payload for an event ID is retained. A repeated ID with matching normalized content is acknowledged as a duplicate; a repeated ID with different content receives a generic conflict response. Neither the log nor response contains the payload or customer fields.

## Logs and errors

Pino is configured with redaction paths for signature/auth headers, secrets, and customer email. Application log statements avoid body content and record only event identifiers and failure categories. Public errors are generic and do not contain stack traces.

Thrown downstream exceptions become fixed, sanitized transient attempt messages. Exception text and stacks are not stored or returned. Store failures use fixed log categories and do not include exception details.

## Local operator action

`npm run retry-dead-letter -- <event-id>` is a local CLI command, not an HTTP route. It starts a new bounded retry cycle only for a dead-lettered event. Attempt numbers remain globally increasing, and earlier outcomes remain in the audit history. A production operator interface would require authentication, authorization, audit history, and safeguards against unsafe repeated side effects.

## Production review still required

Validate the actual provider's signature canonicalization and timestamp rules. Plan secret storage and rotation, network exposure, transport security, persistent volume/database backup, access controls, retention, monitoring, concurrency, and replay/idempotency behavior. The bundled simulation is not a security certification. Delivery is at least once if a process stops after a downstream side effect but before recording success; a real downstream integration should use the event ID as its idempotency key. A reused ID with changed content is surfaced as a conflict so an operator can investigate the upstream inconsistency.
