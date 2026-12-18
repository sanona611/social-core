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
  {
    version: 3,
    name: "friendships_and_blocks",
    sql: `-- Tenant-scoped friendship graph and directional user blocks.
CREATE TABLE public.social_friendships (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  request_id text NOT NULL,
  requester_id text NOT NULL CHECK (length(btrim(requester_id)) BETWEEN 1 AND 128),
  addressee_id text NOT NULL CHECK (length(btrim(addressee_id)) BETWEEN 1 AND 128),
  least_user_id text GENERATED ALWAYS AS (LEAST(requester_id, addressee_id)) STORED,
  greatest_user_id text GENERATED ALWAYS AS (GREATEST(requester_id, addressee_id)) STORED,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, request_id),
  CONSTRAINT social_friendships_distinct_users CHECK (requester_id <> addressee_id),
  CONSTRAINT social_friendships_pair_unique UNIQUE (app_id, least_user_id, greatest_user_id)
);

CREATE INDEX social_friendships_incoming_idx
  ON public.social_friendships (app_id, addressee_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX social_friendships_outgoing_idx
  ON public.social_friendships (app_id, requester_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX social_friendships_accepted_requester_idx
  ON public.social_friendships (app_id, requester_id, updated_at DESC) WHERE status = 'accepted';
CREATE INDEX social_friendships_accepted_addressee_idx
  ON public.social_friendships (app_id, addressee_id, updated_at DESC) WHERE status = 'accepted';

CREATE TABLE public.social_user_blocks (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  blocker_id text NOT NULL CHECK (length(btrim(blocker_id)) BETWEEN 1 AND 128),
  blocked_id text NOT NULL CHECK (length(btrim(blocked_id)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, blocker_id, blocked_id),
  CONSTRAINT social_user_blocks_distinct_users CHECK (blocker_id <> blocked_id)
);
CREATE INDEX social_user_blocks_reverse_idx ON public.social_user_blocks (app_id, blocked_id);

ALTER TABLE public.social_friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_friendships FORCE ROW LEVEL SECURITY;
CREATE POLICY social_friendships_app_isolation ON public.social_friendships
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));

ALTER TABLE public.social_user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_user_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY social_user_blocks_app_isolation ON public.social_user_blocks
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
`,
  },
  {
    version: 4,
    name: "notifications",
    sql: `-- Tenant-scoped in-app notifications.
CREATE TABLE public.social_notifications (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  notification_id text NOT NULL,
  recipient_user_id text NOT NULL CHECK (length(btrim(recipient_user_id)) BETWEEN 1 AND 128),
  actor_user_id text NULL CHECK (actor_user_id IS NULL OR length(btrim(actor_user_id)) BETWEEN 1 AND 128),
  type text NOT NULL CHECK (char_length(type) BETWEEN 1 AND 64 AND type ~ '^[a-z][a-z0-9_.-]*' AND type !~ '[^a-z0-9_.-]'),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz NULL,
  PRIMARY KEY (app_id, notification_id)
);
CREATE INDEX social_notifications_recipient_created_idx
  ON public.social_notifications (app_id, recipient_user_id, created_at DESC, notification_id DESC);
CREATE INDEX social_notifications_unread_idx
  ON public.social_notifications (app_id, recipient_user_id, created_at DESC)
  WHERE read_at IS NULL;
ALTER TABLE public.social_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY social_notifications_app_isolation ON public.social_notifications
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
`,
  },
]);
