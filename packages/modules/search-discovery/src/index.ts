import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export type SearchRelationship = "any" | "friends" | "non_friends";
export interface SearchUsersOptions {
  readonly query: string;
  readonly relationship?: SearchRelationship;
  readonly limit?: number;
  readonly before?: string;
}
export interface SearchUser {
  readonly userId: string;
  readonly displayName: string;
  readonly bio: string;
  readonly avatarKey: string | null;
  readonly relationship: "self" | "friend" | "none";
  readonly createdAt: Date;
}
export interface SearchDiscoveryServices {
  search(actor: ActorContext, options: SearchUsersOptions): Promise<readonly SearchUser[]>;
  setDiscoverable(actor: ActorContext, discoverable: boolean): Promise<void>;
}
export class SearchDiscoveryError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_FOUND", message: string) {
    super(message); this.name = "SearchDiscoveryError";
  }
}
interface SearchRow {
  user_id: string; display_name: string; bio: string; avatar_key: string | null;
  relationship: "self" | "friend" | "none"; created_at: Date | string;
}
const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 128;
const encodeCursor = (name: string, id: string): string => Buffer.from(JSON.stringify({ n: name, id }), "utf8").toString("base64url");
const decodeCursor = (cursor: string): { name: string; id: string } => {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { n?: unknown; id?: unknown };
    if (typeof value.n !== "string" || !validId(value.id)) throw new Error();
    return { name: value.n, id: value.id };
  } catch { throw new SearchDiscoveryError("INVALID_INPUT", "before must be a valid search cursor."); }
};
export function createSearchCursor(user: Pick<SearchUser, "displayName" | "userId">): string {
  return encodeCursor(user.displayName, user.userId);
}

export function createSearchDiscoveryModule(options: { readonly database: DatabaseAdapter }): SocialModule<SearchDiscoveryServices> {
  return {
    name: "search-discovery",
    dependencies: ["profiles", "friendships"],
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new SearchDiscoveryError("INVALID_INPUT", "Actor belongs to another application.");
      };
      return {
        async setDiscoverable(actor, discoverable) {
          assertActor(actor);
          if (typeof discoverable !== "boolean") throw new SearchDiscoveryError("INVALID_INPUT", "discoverable must be boolean.");
          await options.database.transaction(appId, async tx => {
            const result = await tx.query({
              text: "UPDATE public.social_profiles SET discoverable=$3, updated_at=now() WHERE app_id=$1 AND user_id=$2",
              values: [tx.appId, actor.userId, discoverable],
            });
            if (result.rowCount !== 1) throw new SearchDiscoveryError("NOT_FOUND", "Profile was not found.");
          });
        },
        async search(actor, input) {
          assertActor(actor);
          if (!input || typeof input.query !== "string") throw new SearchDiscoveryError("INVALID_INPUT", "query is required.");
          const query = input.query.trim();
          if (query.length < 2 || query.length > 80) throw new SearchDiscoveryError("INVALID_INPUT", "query must contain 2 to 80 characters.");
          const relationship = input.relationship ?? "any";
          if (!["any", "friends", "non_friends"].includes(relationship)) throw new SearchDiscoveryError("INVALID_INPUT", "relationship filter is invalid.");
          const limit = input.limit ?? 20;
          if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new SearchDiscoveryError("INVALID_INPUT", "limit must be between 1 and 50.");
          const cursor = input.before === undefined ? null : decodeCursor(input.before);
          return options.database.transaction(appId, async tx => {
            const result = await tx.query<SearchRow>({
              text: `SELECT p.user_id,p.display_name,p.bio,p.avatar_key,p.created_at,
                CASE WHEN p.user_id=$2 THEN 'self'
                  WHEN EXISTS (SELECT 1 FROM public.social_friendships f
                    WHERE f.app_id=p.app_id AND f.status='accepted'
                      AND f.least_user_id=LEAST($2,p.user_id) AND f.greatest_user_id=GREATEST($2,p.user_id))
                  THEN 'friend' ELSE 'none' END AS relationship
                FROM public.social_profiles p
                WHERE p.app_id=$1 AND p.discoverable=true
                  AND p.user_id<>$2
                  AND p.display_name ILIKE ('%' || $3 || '%')
                  AND NOT EXISTS (SELECT 1 FROM public.social_user_blocks b
                    WHERE b.app_id=p.app_id AND ((b.blocker_id=$2 AND b.blocked_id=p.user_id)
                      OR (b.blocker_id=p.user_id AND b.blocked_id=$2)))
                  AND ($4::text='any'
                    OR ($4::text='friends' AND EXISTS (SELECT 1 FROM public.social_friendships f
                      WHERE f.app_id=p.app_id AND f.status='accepted'
                        AND f.least_user_id=LEAST($2,p.user_id) AND f.greatest_user_id=GREATEST($2,p.user_id)))
                    OR ($4::text='non_friends' AND NOT EXISTS (SELECT 1 FROM public.social_friendships f
                      WHERE f.app_id=p.app_id AND f.status='accepted'
                        AND f.least_user_id=LEAST($2,p.user_id) AND f.greatest_user_id=GREATEST($2,p.user_id))))
                  AND ($5::text IS NULL OR (lower(p.display_name),p.user_id)>($5::text,$6::text))
                ORDER BY lower(p.display_name) ASC,p.user_id ASC LIMIT $7`,
              values: [tx.appId, actor.userId, query, relationship, cursor?.name.toLowerCase() ?? null, cursor?.id ?? null, limit],
            });
            return Object.freeze(result.rows.map(row => Object.freeze({
              userId: row.user_id, displayName: row.display_name, bio: row.bio, avatarKey: row.avatar_key,
              relationship: row.relationship, createdAt: new Date(row.created_at),
            })));
          }, { readOnly: true });
        },
      };
    },
  };
}
