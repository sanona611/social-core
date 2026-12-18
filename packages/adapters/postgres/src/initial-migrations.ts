import type { PostgresMigration } from "./migrations.js";

/** Immutable baseline migration; keep SQL in sync with migrations/001_initial_schema.sql. */
export const INITIAL_POSTGRES_MIGRATIONS: readonly PostgresMigration[] = Object.freeze([
  {
    version: 1,
    name: "initial_schema",
    sql: `-- SocialCore V2 base schema. Tenant-owned rows must always include app_id.
CREATE TABLE public.social_profiles (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  user_id text NOT NULL CHECK (length(btrim(user_id)) > 0),
  display_name text NOT NULL,
  bio text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, user_id)
);

ALTER TABLE public.social_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY social_profiles_app_isolation
  ON public.social_profiles
  FOR ALL
  USING (
    current_setting('social.app_id', true) IS NOT NULL
    AND app_id = current_setting('social.app_id', true)
  )
  WITH CHECK (
    current_setting('social.app_id', true) IS NOT NULL
    AND app_id = current_setting('social.app_id', true)
  );

CREATE INDEX social_profiles_app_created_idx
  ON public.social_profiles (app_id, created_at DESC);
`,
  },
  {
    version: 2,
    name: "profile_avatar_key",
    sql: `-- Avatar references remain tenant-owned through the existing profile RLS policy.
ALTER TABLE public.social_profiles
  ADD COLUMN avatar_key text NULL
  CHECK (avatar_key IS NULL OR length(btrim(avatar_key)) BETWEEN 1 AND 160);
`,
  },
]);
