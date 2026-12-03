# Case study: recovering a signed order webhook flow

> **Original demonstration project.** The scenario below is simulated for a portfolio case study. It does not describe work performed for a client.

## Simulated failure scenario

An order integration can fail in several places at once: legitimate calls may be rejected by a signature mismatch, provider payload changes may fail parsing, replayed deliveries may repeat CRM actions, and temporary CRM outages may leave no durable retry path. A permanent downstream error also needs a clear terminal state and a safe operator recovery step.

## How root causes were isolated

The demonstration separates the inbound boundary from delivery. Tests independently exercise exact-byte signature verification and timestamp checks, then schema validation and normalization, and finally persistence and downstream outcomes. This makes an authentication problem distinguishable from a payload contract issue or a downstream delivery failure. The fake CRM uses named, deterministic outcome sequences, so each failure can be repeated without random behavior or external services.

## Design decisions

- Verify the untouched body before parsing so JSON formatting changes alter the signed bytes as expected.
- Include timestamp in the HMAC and reject requests outside a five-minute default window.
- Normalize provider-specific fields into a small internal order event.
- Persist the event ID before delivery and enforce uniqueness in SQLite.
- Record every attempt and schedule retries using exponential backoff.
- Stop on permanent failures or the attempt limit and mark the event dead-lettered.
- Keep manual replay local and conditional on dead-letter status.

## Implemented repair

The Express endpoint authenticates, bounds, validates, normalizes, and durably accepts events. A deterministic downstream adapter illustrates success, transient failure, and permanent failure. A poller processes due retry records, and a local CLI safely requeues a dead letter. Health and readiness endpoints provide basic operational checks without exposing event data.

## How acceptance criteria prove the outcome

The tests verify valid and invalid MAC behavior, timestamp rejection, schema and normalization behavior, duplicate suppression, attempt history, retry scheduling and recovery, max-attempt dead lettering, manual retry, request size limits, operational checks, and non-disclosure of the sample customer field. The `npm run demo` sequence provides a concise, repeatable walkthrough of the same integration lifecycle.

## What would change for a real client

First confirm the provider's exact signing contract and real payload variants. Then map the client's order/CRM semantics and idempotency key, agree on delivery and retry expectations, and inspect deployment constraints. A multi-instance production service would likely use a shared database or queue with worker leases, authenticated operational controls, metrics/alerts, retention and backup policies, managed secret rotation, and staged integration testing against a sandbox. Those choices depend on the client's environment and are not claimed as implemented here.
