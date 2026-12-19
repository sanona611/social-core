export { AuthorizationService, InvalidAuthorizationInputError } from "./authorization/authorization.service.js";
export type { AppRole, AuthorizationPort, AuthorizationServiceOptions, RoleAssignment } from "./authorization/authorization.service.js";
export type { AppId, AppUserId } from "./identity/identity.types.js";
export { AppNotFoundError, AppRegistryConflictError, AppSuspendedError, InvalidAppRegistrationError, AppRegistryService } from "./app-registry/index.js";
export type { AppRegistration, AppRegistryPort, AppStatus, AppStatusChecker, RegisterAppInput } from "./app-registry/index.js";
export { AuditService, AuditChainVerificationService, InvalidAuditEventError, SENSITIVE_AUDIT_METADATA_KEYS } from "./audit/index.js";
export type { AppendAuditEventInput, AuditActor, AuditActorType, AuditEvent, AuditEventIdGenerator, AuditLogPort, AuditOutcome, AuditValue, AuditChainFailure, AuditChainVerification, AuditChainVerificationPort } from "./audit/index.js";
export { AccessTokenAuthenticator, AuthenticationService, InvalidRefreshTokenError, InvalidSessionRequestError, RefreshTokenReuseError, SessionManagerService, CredentialVerificationService, CredentialVerificationError, GoogleIdTokenVerifier, TelegramMiniAppVerifier, TelegramInitDataReplayError } from "./authentication/index.js";
export type { AccessTokenAuthenticationPort, AccessTokenAuthenticatorOptions, ActiveAccessSession, AuthenticatedSession, AppUserIdGenerator, AuthenticationResult, GoogleIdTokenVerifierOptions, TelegramInitDataReplayStore, TelegramMiniAppVerifierOptions, TelegramMiniAppUser, VerifiedTelegramMiniAppData } from "./authentication/index.js";
export type {
  AuthenticatedCredential, CreateSessionInput, RefreshRotationResult, RefreshTokenRecord,
  RotateRefreshTokenInput, SessionManagementPort, SessionManagerOptions, SessionRecord, SessionTokenPair,
  SessionListItem, ProvisionAccountAndSessionInput,
  CredentialNonceStore, CredentialProviderRegistration, CredentialVerificationOptions, CredentialVerificationPort,
  ProviderTokenVerifier, VerifyCredentialInput, VerifiedProviderClaims,
} from "./authentication/index.js";
export { ProfileService, InvalidProfileInputError, ProfileUsernameConflictError } from "./profile/index.js";
export type { AppProfile, ProfileRepository, SaveProfileInput } from "./profile/index.js";

export { FriendshipService, FriendshipConflictError, FriendshipNotFoundError, FriendshipPermissionError, InvalidFriendshipInputError } from "./friendship/index.js";
export type { FriendshipPort, FriendshipRecord, FriendshipStatus, FriendshipServiceOptions } from "./friendship/index.js";

export { MessagingService, InvalidMessagingInputError, MessagingConflictError, MessagingNotFoundError, MessagingPermissionError } from "./messaging/index.js";
export type { ConversationListItem, ConversationRecord, MessagePage, MessageRecord, MessagingPort, MessagingServiceOptions } from "./messaging/index.js";

export { NotificationsService, NotificationOutboxWorker, createNotificationEventId, InvalidNotificationInputError, NotificationNotFoundError } from "./notifications/index.js";
export type { NotificationsServiceOptions, NotificationRecord, NotificationPreference, NotificationPage, NotificationPort, NotificationOutboxEvent, NotificationDeadLetter, NotificationDeadLetterPage, NotificationOutboxStats, ConversationReadState, NotificationDeliveryHandler, NotificationOutboxWorkerOptions, NotificationOutboxBatchResult } from "./notifications/index.js";

export { ModerationService, createModerationReportId, InvalidModerationInputError, ModerationPermissionError } from "./moderation/index.js";
export type { ModerationPort, ModerationReport, ModerationReportReason, ModerationReportStatus, ModerationEvidence, ModerationAction, ModerationActionType, ModerationActionPort, ModerationAppeal, ModerationAppealStatus, ModerationAppealPort } from "./moderation/index.js";

export { PresenceService, InvalidPresenceInputError } from "./presence/index.js";
export type { PresencePort, PresencePrivacy, PresenceStatus, PresenceVisibility, UserPresence, PresenceServiceOptions, PresenceHeartbeat } from "./presence/index.js";

export { AppCapabilitiesService, AppCapabilityDisabledError, InvalidAppCapabilitiesError, APP_CAPABILITY_KEYS } from "./app-capabilities/index.js";
export type { AppCapabilities, AppCapabilitiesPort, AppCapabilityChecker, AppCapabilityKey } from "./app-capabilities/index.js";

export { SocialCoreRuntime, createSocialCore, createSocialCoreFromConnectionString } from "./runtime/index.js";
export type { SocialCoreOptions, SocialCoreConnectionOptions } from "./runtime/index.js";
export { RequestContextFactory } from "./runtime/request-context.js";
export type { AuthenticatedPrincipal, SocialCoreRequestContext } from "./runtime/request-context.js";

export { SocialCoreRequestGuard } from "./runtime/request-guard.js";
export type { RequestAuthenticationInput, RequestAuthorizationPort, RequestGuardResult, AuthorizedRequestExecution } from "./runtime/request-guard.js";

export { ApiErrorMapper } from "./api-errors/api-error-mapper.js";
export type { ApiErrorCategory, ApiErrorDefinition, MappedApiError, ErrorConstructor } from "./api-errors/api-error-mapper.js";

export { createSocialCoreApiErrorMapper } from "./api-errors/default-social-core-errors.js";

export { executeSocialCoreApiRequest } from "./api-errors/guarded-api-execution.js";
export type { SocialCoreApiExecution } from "./api-errors/guarded-api-execution.js";

export { RateLimitService, InvalidRateLimitInputError } from "./rate-limit/index.js";
export type { TokenBucketPolicy, ConsumeRateLimitInput, RateLimitDecision, RateLimitPersistence } from "./rate-limit/index.js";

export { SocialCoreMaintenance } from "./runtime/maintenance.js";
export type { MaintenanceBatchOptions, MaintenanceBatchResult } from "./runtime/maintenance.js";

export { SocialCoreHealth } from "./runtime/health.js";
export type { SocialCoreHealthStatus, SocialCoreHealthResult } from "./runtime/health.js";

export { AdminMonitoringApi } from "./admin/admin-monitoring.api.js";
export type { AdminMonitoringPrincipal, AdminMonitoringRequest, AdminMonitoringResponse, AdminMonitoringAuthenticator } from "./admin/admin-monitoring.api.js";

export { GameDataService, InvalidGameDataInputError } from "./game-data/index.js";
export type { GameDataServiceOptions, PlayerGameData, PlayerGameDataDocument, PlayerGameDataRepository, GameDataValue } from "./game-data/index.js";
export { PostgresGameDataPersistence } from "./postgres/index.js";

export { GameDataSchemaService, InvalidGameDataSchemaError, GameDataSchemaValidationError, GameDataSchemaConflictError } from "./game-data/index.js";
export type { GameDataSchemaServiceOptions, GameDataSchema, GameDataSchemaType, GameDataSchemaVersion, GameDataSchemaRepository } from "./game-data/index.js";
export { validateGameDataSchema, assertGameDataSchemaValue } from "./game-data/index.js";
export { PostgresGameDataSchemaPersistence } from "./postgres/index.js";

export { GameDataCollectionService, GameDataCollectionConflictError, InvalidGameDataCollectionInputError, GameDataCollectionQueryIndexConflictError } from "./game-data/index.js";
export type { GameDataCollectionDocument, GameDataCollectionRepository, GameDataCollectionSchema, GameDataCollectionQueryIndex } from "./game-data/index.js";
export { PostgresGameDataCollectionPersistence } from "./postgres/index.js";

export { GameDataInventoryService, InvalidGameDataInventoryInputError, GameDataCatalogConflictError, GameDataInventoryConflictError } from "./game-data/index.js";
export type { GameDataCatalogItem, GameDataEquippedItem, GameDataItemMode, GameDataStackBalance, GameDataUniqueItem, GameDataInventoryPage, GameDataInventoryRepository } from "./game-data/index.js";
export { PostgresGameDataInventoryPersistence } from "./postgres/index.js";

export { GameWalletService, GameWalletConflictError, InvalidGameWalletInputError } from "./game-data/index.js";
export { GameRewardService, GameRewardConflictError, InvalidGameRewardInputError } from "./game-data/index.js";
export type { GameRewardDefinition, GameRewardGrant, GameRewardRepository } from "./game-data/index.js";
export { PostgresGameRewardPersistence } from "./postgres/index.js";
export type { GameWalletCurrency, GameWalletBalance, GameWalletLedgerEntry, GameWalletRepository } from "./game-data/index.js";
export { PostgresGameWalletPersistence } from "./postgres/index.js";

export { GameProgressionService, GameProgressionConflictError, InvalidGameProgressionInputError } from "./game-data/index.js";
export type { GameProgressionTrack, GamePlayerProgress, GameProgressionEvent, GameProgressionRepository } from "./game-data/index.js";
export { PostgresGameProgressionPersistence } from "./postgres/index.js";

export { GameAchievementService, GameAchievementConflictError, InvalidGameAchievementInputError } from "./game-data/index.js";
export type { GameAchievementDefinition, GameAchievementUnlock, GameAchievementRepository } from "./game-data/index.js";
export { PostgresGameAchievementPersistence } from "./postgres/index.js";


export { GameQuestService, GameQuestConflictError, InvalidGameQuestInputError } from "./game-data/index.js";
export type { GameQuestDefinition, GameQuestObjective, GamePlayerQuest, GameQuestObjectiveProgress, GameQuestProgressEvent, GameQuestRepository } from "./game-data/index.js";
export { PostgresGameQuestPersistence } from "./postgres/index.js";

export { GameSeasonsEventsService, InvalidGameSeasonEventInputError, GameSeasonEventConflictError } from "./game-data/index.js";
export type { GameSeason, GameSeasonStatus, GameSeasonEvent, GameEventScore, GameEventScoreEvent, GameLeaderboardEntry, GameSeasonsEventsRepository } from "./game-data/index.js";
export { PostgresGameSeasonsEventsPersistence } from "./postgres/index.js";

export { GameLiveOperationsService, InvalidGameLiveOperationsInputError, GameLiveOperationsConflictError } from "./game-data/index.js";
export type { GameEventOperations, GameEventParticipation, GameEventOperationRecord, GameLiveOperationsRepository, GameEventOperationalStatus } from "./game-data/index.js";
export { PostgresGameLiveOperationsPersistence } from "./postgres/index.js";

export { GameEventSettlementService, InvalidGameEventSettlementInputError, GameEventSettlementConflictError } from "./game-data/index.js";
export type { GameEventSettlement, GameEventSettlementEntry, GameEventSettlementTier, GameEventSettlementRepository } from "./game-data/index.js";
export { PostgresGameEventSettlementPersistence } from "./postgres/index.js";
