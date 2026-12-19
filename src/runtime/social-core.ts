import { randomBytes, randomUUID } from "node:crypto";
import { Pool, type PoolConfig } from "pg";
import type { Pool as PgPool } from "pg";
import type { IdentityId } from "../identity/identity.types.js";
import { AppRegistryService } from "../app-registry/app-registry.service.js";
import { AppCapabilitiesService } from "../app-capabilities/app-capabilities.service.js";
import { AuditService } from "../audit/audit.service.js";
import { AuditChainVerificationService } from "../audit/audit-verification.service.js";
import { SessionManagerService } from "../authentication/session-manager.service.js";
import { AccessTokenAuthenticator } from "../authentication/access-token-authenticator.service.js";
import { ExternalIdentityRegistryService } from "../external-identity/index.js";
import { AuthorizationService } from "../authorization/authorization.service.js";
import { ProfileService } from "../profile/profile.service.js";
import { FriendshipService } from "../friendship/friendship.service.js";
import { MessagingService } from "../messaging/messaging.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { NotificationOutboxWorker, type NotificationDeliveryHandler } from "../notifications/notification-outbox-worker.js";
import type { NotificationDeadLetterPage, NotificationOutboxStats } from "../notifications/notifications.types.js";
import { ModerationService } from "../moderation/moderation.service.js";
import { PresenceService } from "../presence/presence.service.js";
import { PostgresPersistence, PostgresPresencePersistence, PostgresAppCapabilitiesPersistence, PostgresRateLimitPersistence, PostgresAppRegistryPersistence, PostgresGameDataPersistence } from "../postgres/index.js";
import { RateLimitService } from "../rate-limit/rate-limit.service.js";
import type { TokenBucketPolicy } from "../rate-limit/rate-limit.types.js";
import type { SessionManagerOptions } from "../authentication/session.types.js";
import { AuthenticationService } from "../authentication/authentication.service.js";
import { CredentialVerificationService } from "../authentication/credential-verification.service.js";
import type { CredentialNonceStore, CredentialProviderRegistration, CredentialVerificationOptions } from "../authentication/credential-verification.types.js";
import type { TelegramMiniAppVerifier } from "../authentication/telegram-mini-app-verifier.js";
import type { AppId, AppUserId, IdentityProvider } from "../identity/identity.types.js";
import { RequestContextFactory, type SocialCoreRequestContext } from "./request-context.js";
import { SocialCoreRequestGuard } from "./request-guard.js";
import { createSocialCoreApiErrorMapper } from "../api-errors/default-social-core-errors.js";
import { executeSocialCoreApiRequest, type SocialCoreApiExecution } from "../api-errors/guarded-api-execution.js";
import type { RequestAuthenticationInput } from "./request-guard.js";
import { SocialCoreMaintenance } from "./maintenance.js";
import { SocialCoreHealth } from "./health.js";
import { SocialCoreClient, SocialCoreAdmin } from "./facades.js";
import { SocialCoreAdminMonitoring } from "../admin/admin-monitoring.service.js";
import { GameDataService } from "../game-data/game-data.service.js";
import { GameDataSchemaService } from "../game-data/game-data-schema.service.js";
import { GameDataCollectionService } from "../game-data/game-data-collection.service.js";
import { GameDataInventoryService } from "../game-data/game-data-inventory.service.js";
import { PostgresGameDataSchemaPersistence, PostgresGameDataCollectionPersistence, PostgresGameDataInventoryPersistence, PostgresGameWalletPersistence } from "../postgres/index.js";
import { GameWalletService } from "../game-data/game-wallet.service.js";
import { GameRewardService } from "../game-data/game-reward.service.js";
import { PostgresGameRewardPersistence } from "../postgres/game-reward.persistence.js";
import { GameProgressionService } from "../game-data/game-progression.service.js";
import { PostgresGameProgressionPersistence } from "../postgres/game-progression.persistence.js";
import { GameAchievementService } from "../game-data/game-achievement.service.js";
import { PostgresGameAchievementPersistence } from "../postgres/game-achievement.persistence.js";
import { GameQuestService } from "../game-data/game-quest.service.js";
import { PostgresGameQuestPersistence } from "../postgres/game-quest.persistence.js";
import { GameSeasonsEventsService } from "../game-data/game-seasons-events.service.js";
import { PostgresGameSeasonsEventsPersistence } from "../postgres/game-seasons-events.persistence.js";
import { GameLiveOperationsService } from "../game-data/game-live-operations.service.js";
import { GameEventSettlementService } from "../game-data/game-event-settlement.service.js";
import { PostgresGameEventSettlementPersistence } from "../postgres/game-event-settlement.persistence.js";
import { PostgresGameLiveOperationsPersistence } from "../postgres/game-live-operations.persistence.js";

const DEFAULT_API_RATE_LIMIT: TokenBucketPolicy = Object.freeze({
  key: "api.default",
  capacity: 120,
  refillPerSecond: 2,
});

export interface SocialCoreOptions {
  /** A shared pg Pool. The runtime does not close it unless ownsPool is true. */
  readonly pool: PgPool;
  /** Separate trusted control-plane connection for global app registry/capability data. */
  readonly controlPlanePool?: PgPool;
  readonly ownsPool?: boolean;
  readonly ownsControlPlanePool?: boolean;
  readonly now?: () => Date;
  readonly session?: SessionManagerOptions;
  /** Existing app role assigned idempotently after every successful login. */
  readonly defaultUserRoleId?: string;
  /** Explicit allow-list of cryptographic provider verifiers for each app/provider pair. */
  readonly credentialProviders?: readonly CredentialProviderRegistration[];
  /** Must atomically consume only a server-issued, unexpired nonce. Missing store fails closed. */
  readonly credentialNonceStore?: CredentialNonceStore;
  readonly credentialVerification?: CredentialVerificationOptions;
  /** Optional trusted provider adapter; when supplied, runtime exposes a managed polling worker. */
  readonly notificationDeliveryHandler?: NotificationDeliveryHandler;
  readonly notificationOutboxWorkerOptions?: Omit<import("../notifications/notification-outbox-worker.js").NotificationOutboxWorkerOptions, "handler" | "now">;
  /** Client-side timeout for readiness probes; defaults to 3000ms. */
  readonly healthCheckTimeoutMs?: number;
  /** Default per-account API token bucket. Set false only for an explicitly trusted deployment. */
  readonly defaultApiRateLimit?: TokenBucketPolicy | false;
}

export interface SocialCoreConnectionOptions {
  readonly connectionString: string;
  /** Optional distinct login for global control-plane operations; never use a tenant runtime login here. */
  readonly controlPlaneConnectionString?: string;
  readonly pool?: Omit<PoolConfig, "connectionString">;
  readonly now?: () => Date;
  readonly session?: SessionManagerOptions;
  /** Existing app role assigned idempotently after every successful login. */
  readonly defaultUserRoleId?: string;
  readonly credentialProviders?: readonly CredentialProviderRegistration[];
  readonly credentialNonceStore?: CredentialNonceStore;
  readonly credentialVerification?: CredentialVerificationOptions;
  readonly notificationDeliveryHandler?: NotificationDeliveryHandler;
  readonly notificationOutboxWorkerOptions?: Omit<import("../notifications/notification-outbox-worker.js").NotificationOutboxWorkerOptions, "handler" | "now">;
  readonly healthCheckTimeoutMs?: number;
  readonly defaultApiRateLimit?: TokenBucketPolicy | false;
}

/** Fully wired PostgreSQL-backed service graph. Construct through createSocialCore(). */
export class SocialCoreRuntime {
  readonly persistence: PostgresPersistence;
  readonly presencePersistence: PostgresPresencePersistence;
  readonly rateLimitPersistence: PostgresRateLimitPersistence;
  readonly rateLimits: RateLimitService;
  readonly maintenance: SocialCoreMaintenance;
  readonly health: SocialCoreHealth;
  readonly appRegistry: AppRegistryService;
  readonly capabilities: AppCapabilitiesService;
  private readonly externalIdentities: ExternalIdentityRegistryService;
  readonly sessions: SessionManagerService;
  readonly credentialVerification: CredentialVerificationService;
  readonly authentication: AuthenticationService;
  readonly accessTokens: AccessTokenAuthenticator;
  readonly requestContexts: RequestContextFactory;
  readonly requestGuard: SocialCoreRequestGuard;
  /** Default explicit domain-error registry; hosts may add their own mappings. */
  readonly apiErrors = createSocialCoreApiErrorMapper();
  readonly authorization: AuthorizationService;
  readonly profiles: ProfileService;
  readonly friendships: FriendshipService;
  readonly messaging: MessagingService;
  readonly notifications: NotificationsService;
  readonly notificationOutboxWorker: NotificationOutboxWorker | null;
  /** Trusted operational API; never expose directly to tenant-facing clients. */
  readonly notificationOutboxOperations: {
    listDeadLetters(input: { appId: AppId; before?: string | null; limit?: number }): Promise<NotificationDeadLetterPage>;
    requeueDeadLetter(input: { appId: AppId; eventId: string }): Promise<boolean>;
    getStats(input: { appId: AppId }): Promise<NotificationOutboxStats>;
  };
  readonly moderation: ModerationService;
  readonly presence: PresenceService;
  readonly gameData: GameDataService;
  /** Trusted host API for registering immutable collection schemas. */
  readonly gameDataSchemas: GameDataSchemaService;
  readonly gameDataCollections: GameDataCollectionService;
  /** Trusted host API for catalog registration and authoritative inventory mutations. */
  readonly gameDataInventory: GameDataInventoryService;
  /** Trusted host-only wallet mutations and player wallet read service. */
  readonly gameWallet: GameWalletService;
  /** Trusted host-only reward registration and grant API. */
  readonly gameRewards: GameRewardService;
  /** Trusted-host XP progression, track registration, and progress history. */
  readonly gameProgression: GameProgressionService;
  /** Trusted-host achievement registration and unlocks, optionally linked to progression and rewards. */
  readonly gameAchievements: GameAchievementService;
  /** Trusted-host quest registration, progress, completion, XP and reward integration. */
  readonly gameQuests: GameQuestService;
  /** Trusted-host season scheduling, timed event scoring, and bounded leaderboards. */
  readonly gameSeasonsEvents: GameSeasonsEventsService;
  /** Trusted-host live controls, participant capacity, and immutable operation history. */
  readonly gameLiveOperations: GameLiveOperationsService;
  /** Trusted-host final leaderboard snapshots and idempotent event reward distribution. */
  readonly gameEventSettlements: GameEventSettlementService;
  readonly audit: AuditService;
  readonly auditVerification: AuditChainVerificationService;
  readonly client: SocialCoreClient;
  readonly admin: SocialCoreAdmin;

  private closed = false;
  private closePromise: Promise<void> | null = null;
  private activeOperations = 0;
  private drainWaiters: Array<() => void> = [];

  private enterOperation(): boolean {
    if (this.closed) return false;
    this.activeOperations += 1;
    return true;
  }

  private leaveOperation(): void {
    this.activeOperations -= 1;
    if (this.activeOperations === 0) {
      const waiters = this.drainWaiters;
      this.drainWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  private waitForApiRequests(): Promise<void> {
    if (this.activeOperations === 0) return Promise.resolve();
    return new Promise((resolve) => this.drainWaiters.push(resolve));
  }

  private runTrackedOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.enterOperation()) {
      return Promise.reject(new Error("SocialCore runtime is shutting down."));
    }
    return operation().finally(() => this.leaveOperation());
  }

  constructor(private readonly options: SocialCoreOptions) {
    if (!options?.pool || typeof options.pool.query !== "function" || typeof options.pool.end !== "function") {
      throw new TypeError("SocialCore requires a valid pg Pool.");
    }
    const now = options.now ?? (() => new Date());
    const pool = options.pool;
    const controlPlanePool = options.controlPlanePool ?? pool;
    this.persistence = new PostgresPersistence(pool);
    this.presencePersistence = new PostgresPresencePersistence(pool);
    this.rateLimitPersistence = new PostgresRateLimitPersistence(pool);
    this.rateLimits = new RateLimitService(this.rateLimitPersistence, now);
    const trackOperation = <T>(operation: () => Promise<T>): Promise<T> | null => {
      if (!this.enterOperation()) return null;
      return operation().finally(() => this.leaveOperation());
    };
    this.maintenance = new SocialCoreMaintenance(this.presencePersistence, this.rateLimitPersistence, this.persistence, now, trackOperation);
    this.health = new SocialCoreHealth(pool, now, () => this.closed, trackOperation, options.healthCheckTimeoutMs);
    this.appRegistry = new AppRegistryService(new PostgresAppRegistryPersistence(controlPlanePool), now);
    this.capabilities = new AppCapabilitiesService(new PostgresAppCapabilitiesPersistence(controlPlanePool), now);
    this.externalIdentities = new ExternalIdentityRegistryService(this.persistence, {
      generate: () => randomUUID() as IdentityId,
    });
    this.sessions = new SessionManagerService(this.persistence, {
      ...options.session,
      ...(options.defaultUserRoleId ? { defaultUserRoleId: options.defaultUserRoleId } : {}),
    });
    this.credentialVerification = new CredentialVerificationService(
      options.credentialProviders ?? [],
      options.credentialNonceStore ?? this.persistence,
      options.credentialVerification ?? { now },
    );
    this.authentication = new AuthenticationService(
      this.credentialVerification,
      this.externalIdentities,
      this.sessions,
      { generate: () => randomUUID() as AppUserId },
      this.capabilities,
      this.appRegistry,
    );
    this.accessTokens = new AccessTokenAuthenticator(this.persistence, { now }, this.capabilities, this.appRegistry);
    this.requestContexts = new RequestContextFactory(this.accessTokens, now);
    this.authorization = new AuthorizationService(this.persistence, { now });
    this.requestGuard = new SocialCoreRequestGuard(this.requestContexts, this.authorization);
    this.profiles = new ProfileService(this.persistence, { now, capabilities: this.capabilities });
    this.friendships = new FriendshipService(this.persistence, { now, capabilities: this.capabilities });
    this.messaging = new MessagingService(this.persistence, { now, capabilities: this.capabilities });
    this.notifications = new NotificationsService(this.persistence, { now, capabilities: this.capabilities });
    this.notificationOutboxOperations = {
      listDeadLetters: input => {
        const operation = () => this.persistence.listNotificationDeadLetters({
          appId:input.appId,before:input.before ?? null,limit:input.limit ?? 50,
        });
        const result = trackOperation(operation);
        if (!result) return Promise.reject(new Error("SocialCore runtime is shutting down."));
        return result;
      },
      requeueDeadLetter: input => {
        const operation = () => this.persistence.requeueNotificationDeadLetter({ ...input, now:now() });
        const result = trackOperation(operation);
        if (!result) return Promise.reject(new Error("SocialCore runtime is shutting down."));
        return result;
      },
      getStats: input => {
        const operation = () => this.persistence.getNotificationOutboxStats({ ...input, now:now() });
        const result = trackOperation(operation);
        if (!result) return Promise.reject(new Error("SocialCore runtime is shutting down."));
        return result;
      },
    };
    this.notificationOutboxWorker = options.notificationDeliveryHandler
      ? new NotificationOutboxWorker(this.persistence, { ...options.notificationOutboxWorkerOptions, handler: options.notificationDeliveryHandler, now })
      : null;
    this.moderation = new ModerationService(this.persistence, this.authorization, { now, capabilities: this.capabilities });
    this.presence = new PresenceService(this.presencePersistence, { now, capabilities: this.capabilities });
    this.gameData = new GameDataService(new PostgresGameDataPersistence(pool), { now, capabilities: this.capabilities });
    this.gameDataSchemas = new GameDataSchemaService(new PostgresGameDataSchemaPersistence(pool), { now, capabilities: this.capabilities });
    this.gameDataCollections = new GameDataCollectionService(new PostgresGameDataCollectionPersistence(pool), this.gameDataSchemas, this.capabilities, now);
    this.gameDataInventory = new GameDataInventoryService(new PostgresGameDataInventoryPersistence(pool), this.capabilities, now);
    this.gameWallet = new GameWalletService(new PostgresGameWalletPersistence(pool), this.capabilities, now);
    this.gameRewards = new GameRewardService(new PostgresGameRewardPersistence(pool), this.gameWallet, this.capabilities, now);
    this.gameProgression = new GameProgressionService(new PostgresGameProgressionPersistence(pool), this.capabilities, now);
    this.gameAchievements = new GameAchievementService(new PostgresGameAchievementPersistence(pool), this.gameProgression, this.gameRewards, this.capabilities, now);
    this.gameQuests = new GameQuestService(new PostgresGameQuestPersistence(pool), this.gameProgression, this.gameRewards, this.capabilities, now);
    this.gameSeasonsEvents = new GameSeasonsEventsService(new PostgresGameSeasonsEventsPersistence(pool), this.capabilities, now);
    this.gameLiveOperations = new GameLiveOperationsService(new PostgresGameLiveOperationsPersistence(pool), this.capabilities, now);
    this.gameEventSettlements = new GameEventSettlementService(new PostgresGameEventSettlementPersistence(pool), this.gameRewards, this.capabilities, now);
    this.audit = new AuditService(this.persistence, { generate: randomUUID }, now);
    this.auditVerification = new AuditChainVerificationService(this.persistence);
    this.client = new SocialCoreClient((input, operation) => this.executeApiRequest(input, operation), this.messaging, this.friendships, this.notifications, this.sessions, this.profiles, this.presence, this.moderation, this.gameData, this.gameDataCollections, this.gameDataInventory, this.gameWallet);
    this.admin = new SocialCoreAdmin(this.notificationOutboxOperations, new SocialCoreAdminMonitoring(pool));
  }


  /**
   * Execute an authenticated, permission-checked operation and map all failures
   * to the runtime's stable, redacted API error envelope.
   */
  executeApiRequest<T>(
    input: RequestAuthenticationInput & { readonly permission: string; readonly rateLimit?: { readonly policy: TokenBucketPolicy; readonly cost?: number } | false },
    operation: (context: SocialCoreRequestContext) => Promise<T> | T,
  ): Promise<SocialCoreApiExecution<T>> {
    if (!this.enterOperation()) {
      return Promise.resolve({
        status: "error",
        error: {
          status: 503,
          body: { error: {
            code: "SERVICE_UNAVAILABLE",
            category: "unavailable",
            message: "The service is shutting down.",
          } },
        },
      });
    }
    const { rateLimit, ...request } = input;
    const configuredDefault = this.options.defaultApiRateLimit === undefined
      ? DEFAULT_API_RATE_LIMIT
      : this.options.defaultApiRateLimit;
    const effectiveRateLimit = rateLimit === false
      ? undefined
      : rateLimit ?? (configuredDefault === false ? undefined : { policy: configuredDefault });
    const execution = executeSocialCoreApiRequest(
      this.requestGuard, request, operation, this.apiErrors,
      effectiveRateLimit ? { service: this.rateLimits, ...effectiveRateLimit } : undefined,
    );
    return execution.finally(() => this.leaveOperation());
  }

  /** Issue a one-time OIDC nonce. Persist it before redirecting the user to the identity provider. */
  createCredentialNonce(appId: AppId, ttlSeconds = 300): Promise<{ nonce: string; expiresAt: Date }> {
    return this.runTrackedOperation(async () => {
      if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 900) {
        throw new TypeError("Credential nonce TTL must be between 60 and 900 seconds.");
      }
      await this.appRegistry.assertActive(appId);
      await this.capabilities.assertEnabled(appId, "identity");
      const store = this.options.credentialNonceStore ?? this.persistence;
      if (!store.issue) throw new Error("The configured credential nonce store does not support issuance.");
      const now = this.options.now?.() ?? new Date();
      const nonce = randomBytes(32).toString("base64url");
      const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
      await store.issue(appId, nonce, expiresAt, now);
      return { nonce, expiresAt };
    });
  }

  /**
   * Resolve a server-trusted principal from a bearer token.
   * appId must be selected by trusted host routing, not copied from client-controlled input.
   */
  authenticateRequest(input: { readonly appId: AppId; readonly accessToken: string }): Promise<SocialCoreRequestContext | null> {
    return this.runTrackedOperation(() => this.requestContexts.create(input));
  }

  /** Authenticate credentials using the configured app/provider verifier registry. */
  authenticate(input: {
    readonly appId: AppId;
    readonly provider: IdentityProvider;
    readonly token: string;
    readonly expectedNonce: string;
  }) {
    return this.runTrackedOperation(async () => {
      return this.authentication.authenticate(input);
    });
  }

  /** Authenticate Telegram initData and atomically reject replay using this runtime's PostgreSQL store. */
  authenticateTelegram(input: {
    readonly appId: AppId;
    readonly initData: string;
    readonly verifier: TelegramMiniAppVerifier;
  }) {
    return this.runTrackedOperation(async () => {
      return this.authentication.authenticateTelegram({ ...input, replayStore: this.persistence });
    });
  }

   /** Rotate a refresh token within its trusted app context and participate in graceful shutdown. */
  rotateRefreshToken(input: { readonly appId: AppId; readonly refreshToken: string }) {
    return this.runTrackedOperation(() => this.sessions.rotateRefreshToken({
      appId: input.appId,
      presentedToken: input.refreshToken,
    }));
  }

  /** Closes only an owned pool; concurrent callers await the same shutdown operation. */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      await this.notificationOutboxWorker?.stop();
      await this.waitForApiRequests();
      if (this.options.ownsControlPlanePool && this.options.controlPlanePool && this.options.controlPlanePool !== this.options.pool) {
        await this.options.controlPlanePool.end();
      }
      if (this.options.ownsPool) await this.options.pool.end();
    })();
    return this.closePromise;
  }
}

/** Build a runtime around a caller-managed pool. */
export function createSocialCore(options: SocialCoreOptions): SocialCoreRuntime {
  return new SocialCoreRuntime(options);
}

/** Build a runtime and transfer ownership of the internally-created pool to it. */
export function createSocialCoreFromConnectionString(options: SocialCoreConnectionOptions): SocialCoreRuntime {
  if (typeof options?.connectionString !== "string" || !options.connectionString.trim()) {
    throw new TypeError("A PostgreSQL connectionString is required.");
  }
  const pool = new Pool({ ...options.pool, connectionString: options.connectionString });
  const controlPlanePool = options.controlPlaneConnectionString
    ? new Pool({ ...options.pool, connectionString: options.controlPlaneConnectionString })
    : undefined;
  try {
    return new SocialCoreRuntime({
      pool, ownsPool: true,
      ...(controlPlanePool ? { controlPlanePool, ownsControlPlanePool: true } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.session ? { session: options.session } : {}),
      ...(options.defaultUserRoleId ? { defaultUserRoleId: options.defaultUserRoleId } : {}),
      ...(options.credentialProviders ? { credentialProviders: options.credentialProviders } : {}),
      ...(options.credentialNonceStore ? { credentialNonceStore: options.credentialNonceStore } : {}),
      ...(options.credentialVerification ? { credentialVerification: options.credentialVerification } : {}),
      ...(options.notificationDeliveryHandler ? { notificationDeliveryHandler: options.notificationDeliveryHandler } : {}),
      ...(options.notificationOutboxWorkerOptions ? { notificationOutboxWorkerOptions: options.notificationOutboxWorkerOptions } : {}),
      ...(options.healthCheckTimeoutMs !== undefined ? { healthCheckTimeoutMs: options.healthCheckTimeoutMs } : {}),
      ...(options.defaultApiRateLimit !== undefined ? { defaultApiRateLimit: options.defaultApiRateLimit } : {}),
    });
  } catch (error) {
    void controlPlanePool?.end();
    void pool.end();
    throw error;
  }
}
