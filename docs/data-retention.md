# Data retention and deletion policy

This document records the current cleanup behavior and the decisions that must be made before introducing destructive retention jobs. It does not establish retention periods or authorize deletion.

## Automated cleanup currently implemented

The scheduled maintenance API exposes bounded cleanup for the following data:

| Data | Current behavior | Boundary |
| --- | --- | --- |
| Presence leases | Deletes expired leases | Expiration timestamp; bounded batch |
| Rate-limit buckets | Deletes buckets older than a caller-supplied cutoff | The caller owns the cutoff policy; bounded batch |
| Credential nonces | Deletes expired nonce records | Expiration timestamp; bounded batch |
| Telegram Mini App replay records | Deletes expired replay records | Expiration timestamp; bounded batch |

The maintenance batch validates its cutoff and batch limit before starting cleanup. These operations are not a general-purpose retention framework.

## Data that must not be purged without an approved policy

The following data classes require explicit product, security, legal, and operational review before adding automated deletion:

- Authentication sessions and refresh-token records. Review revocation semantics, token rotation, session-family relationships, and foreign-key dependencies.
- Audit events and audit-chain heads. Deletion can break chain verification, evidence requirements, and incident investigations. Define archival and chain-verification behavior before considering purging.
- Moderation reports, actions, and captured evidence. Review appeal windows, abuse investigations, legal holds, and references from notifications or audit records.
- Notification outbox events and dead-letter records. Review delivery retries, provider reconciliation, replay/requeue workflows, operational debugging, and any references to source-domain records.
- Messages, attachments, identity-link audit records, and other user-generated or security-relevant records. Review ownership, cross-table references, user deletion requirements, and legal obligations.

Do not infer that a row is safe to delete merely because it is old, dispatched, revoked, or no longer visible to end users.

## Required design work before adding retention jobs

1. Inventory each table's foreign keys, delete actions, indexes, and cross-domain references.
2. Define a retention owner and approved period for each data class; distinguish active records, expired records, archived records, and legal holds.
3. Specify whether deletion is hard delete, anonymization, or archival, and how audit integrity is preserved.
4. Define bounded batch behavior, concurrency control, observability, retry behavior, and dry-run/reporting support.
5. Add PostgreSQL integration tests for FK behavior, tenant isolation, legal holds, and repeatable cleanup.
6. Document backup expiry and restore implications; deletion from the primary database does not immediately remove copies in backups.

Until these decisions are approved, keep cleanup limited to the four expiration-based categories listed above. Do not add retention periods by guesswork.
