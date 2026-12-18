# @social-core/audit

App-scoped audit events with append-only PostgreSQL storage and per-app SHA-256 hash chains.

- Explicit authorization callback for record, list and verification.
- Server-derived actor identity; no client-supplied actor IDs.
- Sensitive metadata keys and values are rejected.
- Transactional sequence allocation serializes concurrent writers per app.
- Database triggers reject event updates/deletes; RLS isolates apps.
- Verification recomputes every event hash and compares the stored chain head.

Apply PostgreSQL migration 009 before registering the module. Hash chains are tamper-evident, not tamper-proof; protect database credentials and backups and export checkpoints independently.
