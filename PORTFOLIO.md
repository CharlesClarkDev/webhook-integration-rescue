# Upwork portfolio draft

**Project title:** Webhook Integration Rescue

**Short description:** An original technical demonstration of a reliable signed order webhook receiver, with durable deduplication, controlled retries, dead-letter handling, and a reproducible local demo.

**Problem:** Webhook integrations can reject legitimate events, break when payloads change, process provider retries twice, or lose updates during downstream outages.

**Solution:** Built a bounded example flow that verifies timestamped HMAC signatures against raw request bytes, validates and normalizes events, stores event and attempt state in SQLite, and retries deterministic downstream failures with exponential backoff.

**Deliverables:** TypeScript/Express service, SQLite initialization, safe local dead-letter retry CLI, health/readiness endpoints, automated tests, Dockerfile, CI workflow, security and architecture notes, and deterministic walkthrough.

**Relevant skills:** Webhook troubleshooting, API integration, TypeScript, Node.js, Express, HMAC authentication, schema validation, SQLite, idempotency, retry design, automated testing, Docker, technical documentation.

**Suggested screenshot captions:**

1. “Deterministic demo: valid delivery, duplicate suppression, and signature/replay rejection.”
2. “Durable retry history: transient recovery and permanent failure dead-lettering.”
3. “Test suite and architecture: signed ingress, SQLite state, and controlled downstream delivery.”
