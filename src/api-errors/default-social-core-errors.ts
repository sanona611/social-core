import { AppNotFoundError, AppRegistryConflictError, AppSuspendedError, InvalidAppRegistrationError } from "../app-registry/app-registry.types.js";
import { AppCapabilityDisabledError, InvalidAppCapabilitiesError } from "../app-capabilities/app-capabilities.types.js";
import { InvalidRefreshTokenError, InvalidSessionRequestError, RefreshTokenReuseError } from "../authentication/session-manager.service.js";
import { CredentialVerificationError } from "../authentication/credential-verification.types.js";
import { TelegramInitDataReplayError } from "../authentication/telegram-mini-app-verifier.js";
import { InvalidAuthorizationInputError } from "../authorization/authorization.service.js";
import { FriendshipConflictError, FriendshipNotFoundError, FriendshipPermissionError, InvalidFriendshipInputError } from "../friendship/friendship.types.js";
import { MessagingConflictError, MessagingNotFoundError, MessagingPermissionError, InvalidMessagingInputError } from "../messaging/messaging.types.js";
import { InvalidNotificationInputError, NotificationNotFoundError } from "../notifications/notifications.types.js";
import { InvalidModerationInputError, ModerationPermissionError } from "../moderation/moderation.types.js";
import { InvalidPresenceInputError } from "../presence/presence.types.js";
import { InvalidProfileInputError, ProfileUsernameConflictError } from "../profile/profile.types.js";
import { InvalidAuditEventError } from "../audit/audit.types.js";
import { InvalidRateLimitInputError } from "../rate-limit/rate-limit.types.js";
import { InvalidGameDataInputError } from "../game-data/game-data.types.js";
import { InvalidGameDataSchemaError, GameDataSchemaValidationError, GameDataSchemaConflictError } from "../game-data/game-data-schema.types.js";
import { InvalidGameDataCollectionInputError, GameDataCollectionConflictError, GameDataCollectionQueryIndexConflictError } from "../game-data/game-data-collection.types.js";
import { InvalidGameDataInventoryInputError, GameDataCatalogConflictError, GameDataInventoryConflictError } from "../game-data/game-data-inventory.types.js";
import { InvalidGameRewardInputError, GameRewardConflictError } from "../game-data/game-reward.types.js";
import { InvalidGameProgressionInputError, GameProgressionConflictError } from "../game-data/game-progression.types.js";
import { InvalidGameAchievementInputError, GameAchievementConflictError } from "../game-data/game-achievement.types.js";
import { InvalidGameQuestInputError, GameQuestConflictError } from "../game-data/game-quest.types.js";
import { InvalidGameSeasonEventInputError, GameSeasonEventConflictError } from "../game-data/game-seasons-events.types.js";
import { InvalidGameLiveOperationsInputError, GameLiveOperationsConflictError } from "../game-data/game-live-operations.types.js";
import { InvalidGameEventSettlementInputError, GameEventSettlementConflictError } from "../game-data/game-event-settlement.types.js";
import { ApiErrorMapper, type ApiErrorDefinition } from "./api-error-mapper.js";

const definitions = {
  validation: { status: 400, category: "validation", message: "The request is invalid." },
  unauthenticated: { status: 401, category: "unauthenticated", message: "Authentication is required or the credential is invalid." },
  forbidden: { status: 403, category: "forbidden", message: "The operation is not permitted." },
  notFound: { status: 404, category: "not_found", message: "The requested resource was not found." },
  conflict: { status: 409, category: "conflict", message: "The request conflicts with the current resource state." },
} as const;

/** Creates a mapper preconfigured for the domain errors currently exposed by SocialCore. */
export function createSocialCoreApiErrorMapper(): ApiErrorMapper {
  const mapper = new ApiErrorMapper();
  const add = (types: readonly (abstract new (...args: any[]) => Error)[], status: number, category: ApiErrorDefinition["category"], code: string, message: string) => {
    for (const type of types) mapper.register(type, { status, category, code, message });
  };
  add([InvalidAppRegistrationError, InvalidAppCapabilitiesError, InvalidSessionRequestError, InvalidAuthorizationInputError,
    InvalidFriendshipInputError, InvalidMessagingInputError,
    InvalidNotificationInputError, InvalidModerationInputError, InvalidPresenceInputError, InvalidProfileInputError,
    InvalidAuditEventError, InvalidRateLimitInputError, InvalidGameDataInputError,
    InvalidGameDataSchemaError, GameDataSchemaValidationError, InvalidGameDataCollectionInputError, InvalidGameDataInventoryInputError, InvalidGameRewardInputError, InvalidGameProgressionInputError, InvalidGameAchievementInputError, InvalidGameQuestInputError, InvalidGameSeasonEventInputError, InvalidGameLiveOperationsInputError, InvalidGameEventSettlementInputError],
    definitions.validation.status, definitions.validation.category, "INVALID_REQUEST", definitions.validation.message);
  add([InvalidRefreshTokenError, RefreshTokenReuseError, CredentialVerificationError, TelegramInitDataReplayError],
    definitions.unauthenticated.status, definitions.unauthenticated.category, "AUTHENTICATION_FAILED", definitions.unauthenticated.message);
  add([AppSuspendedError, AppCapabilityDisabledError, FriendshipPermissionError, MessagingPermissionError, ModerationPermissionError],
    definitions.forbidden.status, definitions.forbidden.category, "OPERATION_FORBIDDEN", definitions.forbidden.message);
  add([AppNotFoundError, FriendshipNotFoundError, MessagingNotFoundError, NotificationNotFoundError],
    definitions.notFound.status, definitions.notFound.category, "RESOURCE_NOT_FOUND", definitions.notFound.message);
  add([AppRegistryConflictError, FriendshipConflictError, MessagingConflictError, ProfileUsernameConflictError,
    GameDataSchemaConflictError, GameDataCollectionConflictError, GameDataCollectionQueryIndexConflictError, GameDataCatalogConflictError, GameDataInventoryConflictError, GameRewardConflictError, GameProgressionConflictError, GameAchievementConflictError, GameQuestConflictError, GameSeasonEventConflictError, GameLiveOperationsConflictError, GameEventSettlementConflictError],
    definitions.conflict.status, definitions.conflict.category, "RESOURCE_CONFLICT", definitions.conflict.message);
  return mapper;
}
