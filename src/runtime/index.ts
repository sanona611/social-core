export { SocialCoreRuntime, createSocialCore, createSocialCoreFromConnectionString } from "./social-core.js";
export type { SocialCoreOptions, SocialCoreConnectionOptions } from "./social-core.js";
export { RequestContextFactory } from "./request-context.js";
export type { AuthenticatedPrincipal, SocialCoreRequestContext } from "./request-context.js";

export { SocialCoreRequestGuard } from "./request-guard.js";
export type { RequestAuthenticationInput, RequestAuthorizationPort, RequestGuardResult, AuthorizedRequestExecution } from "./request-guard.js";

export { SocialCoreMaintenance } from "./maintenance.js";
export type { MaintenanceBatchOptions, MaintenanceBatchResult } from "./maintenance.js";

export { SocialCoreHealth } from "./health.js";
export type { SocialCoreHealthStatus, SocialCoreHealthResult } from "./health.js";

export { NotificationOutboxWorker } from "../notifications/notification-outbox-worker.js";
export type { NotificationDeliveryHandler, NotificationOutboxWorkerOptions, NotificationOutboxBatchResult } from "../notifications/notification-outbox-worker.js";
export type { NotificationDeadLetter, NotificationDeadLetterPage } from "../notifications/notifications.types.js";

export { SocialCoreClient, SocialCoreAdmin } from "./facades.js";
export type { ProtectedRequest, ProtectedExecutor } from "./facades.js";
