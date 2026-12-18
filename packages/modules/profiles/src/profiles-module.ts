import type {
  ActorContext,
  DatabaseAdapter,
  SocialModule,
  TenantTransaction,
} from "@social-core/core-foundation";

export interface Profile {
  readonly appId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly bio: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UpdateMyProfileInput {
  readonly displayName: string;
  readonly bio?: string;
}

export interface ProfilesServices {
  getMyProfile(actor: ActorContext): Promise<Profile | null>;
  updateMyProfile(actor: ActorContext, input: UpdateMyProfileInput): Promise<Profile>;
}

export class ProfileValidationError extends Error {
  readonly code = "INVALID_PROFILE_INPUT";

  constructor(message: string) {
    super(message);
    this.name = "ProfileValidationError";
  }
}

interface ProfileRow {
  app_id: string;
  user_id: string;
  display_name: string;
  bio: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapProfile(row: ProfileRow): Profile {
  return Object.freeze({
    appId: row.app_id,
    userId: row.user_id,
    displayName: row.display_name,
    bio: row.bio,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at),
  });
}

function validateInput(input: UpdateMyProfileInput): { displayName: string; bio: string } {
  if (!input || typeof input.displayName !== "string") {
    throw new ProfileValidationError("displayName is required.");
  }
  const displayName = input.displayName.trim();
  const bio = input.bio ?? "";
  if (!displayName || displayName.length > 80) {
    throw new ProfileValidationError("displayName must contain 1 to 80 characters.");
  }
  if (typeof bio !== "string" || bio.length > 500) {
    throw new ProfileValidationError("bio must not exceed 500 characters.");
  }
  return { displayName, bio: bio.trim() };
}

export function createProfilesModule(options: {
  readonly database: DatabaseAdapter;
}): SocialModule<ProfilesServices> {
  return {
    name: "profiles",
    register(context) {
      const appId = context.app.id;

      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) {
          throw new Error("Actor belongs to a different application.");
        }
      };

      return {
        async getMyProfile(actor) {
          assertActor(actor);
          return options.database.transaction(appId, async (tx: TenantTransaction) => {
            const result = await tx.query<ProfileRow>({
              text: `SELECT app_id, user_id, display_name, bio, created_at, updated_at
                     FROM public.social_profiles WHERE app_id = $1 AND user_id = $2`,
              values: [tx.appId, actor.userId],
            });
            return result.rows[0] ? mapProfile(result.rows[0]) : null;
          }, { readOnly: true });
        },

        async updateMyProfile(actor, input) {
          assertActor(actor);
          const normalized = validateInput(input);
          return options.database.transaction(appId, async (tx: TenantTransaction) => {
            const result = await tx.query<ProfileRow>({
              text: `INSERT INTO public.social_profiles(app_id, user_id, display_name, bio)
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT (app_id, user_id) DO UPDATE
                     SET display_name = EXCLUDED.display_name,
                         bio = EXCLUDED.bio,
                         updated_at = now()
                     RETURNING app_id, user_id, display_name, bio, created_at, updated_at`,
              values: [tx.appId, actor.userId, normalized.displayName, normalized.bio],
            });
            const row = result.rows[0];
            if (!row) throw new Error("Profile upsert returned no row.");
            return mapProfile(row);
          });
        },
      };
    },
  };
}
