# Upwork portfolio draft

**Project title:** Webhook Integration Rescue

**Short description:** An original technical demonstration of a signed order webhook receiver, with durable duplicate detection, conflicting event ID protection, cycle-aware retries, dead-letter handling, and a reproducible local demo.

**Problem:** Webhook integrations can reject legitimate events, break when payloads change, process provider retries twice, or lose updates during downstream outages.

**Solution:** Built a bounded example flow that verifies timestamped HMAC signatures against raw request bytes, validates and normalizes events, distinguishes identical retries from conflicting event ID reuse, and stores cycle-aware attempt history in SQLite. Retry limits apply per cycle while attempt numbers remain monotonic across manual dead-letter recovery.

**Deliverables:** TypeScript/Express service, SQLite initialization, safe local dead-letter retry CLI, health/readiness endpoints, automated tests, Dockerfile with CI smoke-test workflow, security and architecture notes, and deterministic walkthrough.

**Relevant skills:** Webhook troubleshooting, API integration, TypeScript, Node.js, Express, HMAC authentication, schema validation, SQLite, idempotency, retry design, automated testing, Docker, technical documentation.

**Suggested screenshot captions:**

1. “Deterministic demo: valid delivery, duplicate suppression, conflicting ID detection, and signature/replay rejection.”
2. “Cycle-aware retry history: monotonic attempt numbers and fresh bounded manual recovery.”
3. “Test suite and architecture: signed ingress, SQLite state, and controlled downstream delivery.”
