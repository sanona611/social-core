import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { ActorContext, DatabaseAdapter, StorageAdapter, SocialModule } from "@social-core/core-foundation";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_DIMENSION = 6000;
const MAX_INPUT_PIXELS = 24_000_000;
const OUTPUT_SIZE = 512;
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp"]);

export class AvatarValidationError extends Error {
  readonly code = "INVALID_AVATAR";
  constructor(message: string) { super(message); this.name = "AvatarValidationError"; }
}

export interface AvatarAsset {
  readonly key: string;
  readonly contentType: "image/webp";
  readonly size: number;
  readonly width: number;
  readonly height: number;
  readonly cleanupPending: boolean;
}

export interface AvatarsServices {
  uploadMyAvatar(actor: ActorContext, bytes: Uint8Array): Promise<AvatarAsset>;
  getMyAvatar(actor: ActorContext): Promise<Uint8Array | null>;
  deleteMyAvatar(actor: ActorContext): Promise<void>;
}

export interface AvatarsModuleOptions {
  readonly database: DatabaseAdapter;
  readonly storage: StorageAdapter;
}

async function normalizeImage(input: Uint8Array): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > MAX_UPLOAD_BYTES) {
    throw new AvatarValidationError("Avatar must be a non-empty image no larger than 5 MiB.");
  }
  try {
    const image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", animated: false });
    const metadata = await image.metadata();
    if (!metadata.format || !ACCEPTED_FORMATS.has(metadata.format)) {
      throw new AvatarValidationError("Only JPEG, PNG, and WebP images are accepted.");
    }
    if (!metadata.width || !metadata.height || metadata.width > MAX_INPUT_DIMENSION ||
        metadata.height > MAX_INPUT_DIMENSION || metadata.width * metadata.height > MAX_INPUT_PIXELS) {
      throw new AvatarValidationError("Image dimensions exceed the allowed limit.");
    }
    const { data, info } = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", animated: false,
    }).rotate().resize(OUTPUT_SIZE, OUTPUT_SIZE, { fit: "cover", withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 }).toBuffer({ resolveWithObject: true });
    return { bytes: new Uint8Array(data), width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof AvatarValidationError) throw error;
    throw new AvatarValidationError("Image content is malformed or cannot be decoded.");
  }
}

export function createAvatarsModule(options: AvatarsModuleOptions): SocialModule<AvatarsServices> {
  return {
    name: "avatars",
    dependencies: [],
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new Error("Actor belongs to a different application.");
      };
      const findKey = async (userId: string): Promise<string | null> =>
        options.database.transaction(appId, async (tx) => {
          const result = await tx.query<{ avatar_key: string | null }>({
            text: "SELECT avatar_key FROM public.social_profiles WHERE app_id = $1 AND user_id = $2",
            values: [tx.appId, userId],
          });
          return result.rows[0]?.avatar_key ?? null;
        }, { readOnly: true });

      return {
        async uploadMyAvatar(actor, bytes) {
          assertActor(actor);
          const normalized = await normalizeImage(bytes);
          const key = randomUUID();
          const stored = await options.storage.put({
            appId, key, contentType: "image/webp", body: normalized.bytes,
          });
          let oldKey: string | null = null;
          try {
            await options.database.transaction(appId, async (tx) => {
              // Serialize first-time and replacement uploads for this app/user, including when no profile row exists yet.
              await tx.query({
                text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                values: [appId + ":" + actor.userId],
              });
              const result = await tx.query<{ previous_avatar_key: string | null }>({
                text: "WITH previous AS (SELECT avatar_key FROM public.social_profiles WHERE app_id=$1 AND user_id=$2 FOR UPDATE), upserted AS (INSERT INTO public.social_profiles(app_id,user_id,display_name,bio,avatar_key) VALUES($1,$2,$3,'',$4) ON CONFLICT(app_id,user_id) DO UPDATE SET avatar_key=EXCLUDED.avatar_key, updated_at=now() RETURNING user_id) SELECT (SELECT avatar_key FROM previous) AS previous_avatar_key FROM upserted",
                values: [tx.appId, actor.userId, actor.userId, stored.key],
              });
              if (!result.rows[0]) throw new Error("Avatar reference persistence failed.");
              oldKey = result.rows[0].previous_avatar_key;
            });
          } catch (error) {
            await options.storage.delete({ appId, key: stored.key }).catch(() => undefined);
            throw error;
          }
          let cleanupPending = false;
          if (oldKey && oldKey !== stored.key) {
            try { await options.storage.delete({ appId, key: oldKey }); }
            catch { cleanupPending = true; }
          }
          return Object.freeze({
            key: stored.key, contentType: "image/webp" as const, size: stored.size,
            width: normalized.width, height: normalized.height, cleanupPending,
          });
        },
        async getMyAvatar(actor) {
          assertActor(actor);
          const key = await findKey(actor.userId);
          return key ? options.storage.get({ appId, key }) : null;
        },
        async deleteMyAvatar(actor) {
          assertActor(actor);
          const key = await options.database.transaction(appId, async (tx) => {
            const result = await tx.query<{ avatar_key: string | null }>({
              text: "WITH previous AS (SELECT avatar_key FROM public.social_profiles WHERE app_id=$1 AND user_id=$2 FOR UPDATE), cleared AS (UPDATE public.social_profiles SET avatar_key=NULL, updated_at=now() WHERE app_id=$1 AND user_id=$2 RETURNING user_id) SELECT (SELECT avatar_key FROM previous) AS avatar_key FROM cleared",
              values: [tx.appId, actor.userId],
            });
            return result.rows[0]?.avatar_key ?? null;
          });
          if (key) await options.storage.delete({ appId, key });
        },
      };
    },
  };
}
