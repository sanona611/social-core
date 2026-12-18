import type { Profile } from "./profiles-module.js";
import type { TenantTransaction } from "@social-core/core-foundation";

export interface ProfileRecord {
  readonly app_id: string;
  readonly user_id: string;
  readonly display_name: string;
  readonly bio: string;
  readonly avatar_key?: string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

/** SQL persistence for profiles. Tenant scope comes only from the trusted transaction. */
export class ProfileRepository {
  constructor(private readonly transaction: TenantTransaction) {}

  async findByUserId(userId: string): Promise<ProfileRecord | null> {
    const result = await this.transaction.query<ProfileRecord>({
      text: `SELECT app_id, user_id, display_name, bio, avatar_key, created_at, updated_at
             FROM public.social_profiles
             WHERE app_id = $1 AND user_id = $2`,
      values: [this.transaction.appId, userId],
    });
    return result.rows[0] ?? null;
  }

  async upsert(userId: string, input: { displayName: string; bio: string }): Promise<ProfileRecord> {
    const result = await this.transaction.query<ProfileRecord>({
      text: `INSERT INTO public.social_profiles(app_id, user_id, display_name, bio)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (app_id, user_id) DO UPDATE
             SET display_name = EXCLUDED.display_name,
                 bio = EXCLUDED.bio,
                 updated_at = now()
             RETURNING app_id, user_id, display_name, bio, avatar_key, created_at, updated_at`,
      values: [this.transaction.appId, userId, input.displayName, input.bio],
    });
    const row = result.rows[0];
    if (!row) throw new Error("Profile upsert returned no row.");
    return row;
  }
}
