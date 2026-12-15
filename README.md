export { PostgresPersistence } from "./postgres.persistence.js";
export type { PostgresPersistenceOptions } from "./postgres.types.js";


## Moderation reports

Apply migration 011 after migration 010. `ModerationService` accepts reports against exactly one app-local account or message. Reporters can list only their own reports. Review queues and review actions require the app-scoped `reports.review` permission. Reports are isolated by `app_id`; descriptions are bounded and audit events record only the reason, target type, status, and resolution code—not message contents or evidence. A report review is serialized in a transaction and its audit event is appended to the per-app hash chain in that same transaction. The moderation module does not automatically suspend accounts, delete content, or alter notification/read-receipt state; enforcement actions remain separate explicit operations.
