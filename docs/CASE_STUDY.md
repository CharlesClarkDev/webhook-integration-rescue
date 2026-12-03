# Case study: recovering a signed order webhook flow

> **Original demonstration project.** The scenario below is simulated for a portfolio case study. It does not describe work performed for a client.

## Simulated failure scenario

An order integration can fail in several places at once: legitimate calls may be rejected by a signature mismatch, provider payload changes may fail parsing, replayed deliveries may repeat CRM actions, and temporary CRM outages may leave no durable retry path. A permanent downstream error also needs a clear terminal state and a safe operator recovery step. Reusing one provider event ID for different order contents must be detected rather than silently acknowledged as an ordinary retry.

## How root causes were isolated

The demonstration separates the inbound boundary from delivery. Tests independently exercise exact-byte signature verification and timestamp checks, then schema validation and normalization, and finally persistence and downstream outcomes. This distinguishes an authentication problem from a payload contract issue, a duplicate delivery, an event ID collision, or a downstream failure. The fake CRM uses named, deterministic outcome sequences, so each failure can be repeated without random behavior or external services.

## Design decisions

- Verify the untouched body before parsing so JSON formatting changes alter the signed bytes as expected.
- Include timestamp in the HMAC and reject requests outside a five-minute default window.
- Normalize provider-specific fields into a small internal order event.
- Persist the event ID before delivery and compare normalized content on ID reuse.
- Return HTTP 200 for identical event retries and HTTP 409 for conflicting normalized content.
- Give attempts global sequence numbers while also recording cycle and within-cycle numbers.
- Bound retries per cycle; manually requeueing a dead letter increments the cycle and preserves the full prior history.
- Keep manual replay local and conditional on dead-letter status.

## Implemented repair

The Express endpoint authenticates, bounds, validates, normalizes, and durably accepts events. A deterministic downstream adapter illustrates success, transient failure, and permanent failure. The processor converts thrown adapter exceptions into sanitized transient outcomes, protects each due event from another event's failure, and logs store errors without exception details. A poller processes retry records, and a local CLI safely requeues a dead letter while showing cycle and total attempt counts.

## How acceptance criteria prove the outcome

The tests verify valid and invalid MAC behavior, timestamp rejection, schema and normalization behavior, identical duplicate suppression, conflicting event ID rejection, globally monotonic history, per-cycle retry limits, fresh retry allowance after manual requeue, sanitized exceptions, continued processing of later events, store error handling, readiness, request size limits, and redaction. The `npm run demo` sequence provides a concise, repeatable walkthrough of the event lifecycle and retry history.

## What would change for a real client

First confirm the provider's exact signing contract and real payload variants. Then map the client's order/CRM semantics and idempotency key, agree on delivery and retry expectations, and inspect deployment constraints. A multi-instance production service would likely use a shared database or queue with worker leases, authenticated operational controls, metrics/alerts, retention and backup policies, managed secret rotation, and staged integration testing against a sandbox. Those choices depend on the client's environment and are not claimed as implemented here.
