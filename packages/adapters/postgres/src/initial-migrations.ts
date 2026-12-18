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
  {
    version: 5,
    name: "messaging",
    sql: `-- Tenant-scoped one-to-one direct conversations and messages.
CREATE TABLE public.social_conversations (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  conversation_id text NOT NULL,
  participant_low text NOT NULL CHECK (length(btrim(participant_low)) BETWEEN 1 AND 128),
  participant_high text NOT NULL CHECK (length(btrim(participant_high)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NULL,
  last_message_preview text NULL CHECK (last_message_preview IS NULL OR char_length(last_message_preview) <= 160),
  PRIMARY KEY (app_id, conversation_id),
  CONSTRAINT social_conversations_distinct_participants CHECK (participant_low < participant_high),
  CONSTRAINT social_conversations_pair_unique UNIQUE (app_id, participant_low, participant_high)
);
CREATE INDEX social_conversations_participant_recent_idx
  ON public.social_conversations (app_id, participant_low, last_message_at DESC, conversation_id DESC);
CREATE INDEX social_conversations_participant_high_recent_idx
  ON public.social_conversations (app_id, participant_high, last_message_at DESC, conversation_id DESC);

CREATE TABLE public.social_messages (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  message_id text NOT NULL,
  conversation_id text NOT NULL,
  sender_id text NOT NULL CHECK (length(btrim(sender_id)) BETWEEN 1 AND 128),
  recipient_id text NOT NULL CHECK (length(btrim(recipient_id)) BETWEEN 1 AND 128),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, message_id),
  CONSTRAINT social_messages_conversation_fk FOREIGN KEY (app_id, conversation_id)
    REFERENCES public.social_conversations(app_id, conversation_id) ON DELETE CASCADE,
  CONSTRAINT social_messages_distinct_participants CHECK (sender_id <> recipient_id),
  CONSTRAINT social_messages_idempotency_unique UNIQUE (app_id, sender_id, idempotency_key)
);
CREATE INDEX social_messages_history_idx
  ON public.social_messages (app_id, conversation_id, created_at DESC, message_id DESC);
CREATE INDEX social_messages_recipient_idx
  ON public.social_messages (app_id, recipient_id, created_at DESC);

ALTER TABLE public.social_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY social_conversations_app_isolation ON public.social_conversations
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));

ALTER TABLE public.social_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY social_messages_app_isolation ON public.social_messages
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
`,
  },
  {
    version: 6,
    name: "activity_feed",
    sql: `-- App-scoped activity events. Visibility is evaluated against the current friendship graph.
CREATE TABLE public.social_activity_events (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  event_id text NOT NULL,
  actor_user_id text NOT NULL CHECK (length(btrim(actor_user_id)) BETWEEN 1 AND 128),
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 64 AND event_type ~ '^[a-z][a-z0-9_.-]{0,63}' AND event_type !~ '[^a-z0-9_.-]'),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 8192),
  visibility text NOT NULL DEFAULT 'friends' CHECK (visibility IN ('friends', 'private')),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, event_id),
  CONSTRAINT social_activity_events_idempotency_unique UNIQUE (app_id, actor_user_id, idempotency_key)
);
CREATE INDEX social_activity_events_actor_created_idx
  ON public.social_activity_events (app_id, actor_user_id, created_at DESC, event_id DESC);
CREATE INDEX social_activity_events_feed_created_idx
  ON public.social_activity_events (app_id, created_at DESC, event_id DESC);
ALTER TABLE public.social_activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_activity_events FORCE ROW LEVEL SECURITY;
CREATE POLICY social_activity_events_app_isolation ON public.social_activity_events
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));`,
  },
  {
    version: 7,
    name: "profile_discoverability",
    sql: `-- User-controlled directory visibility; existing profiles remain discoverable by default.
ALTER TABLE public.social_profiles
  ADD COLUMN discoverable boolean NOT NULL DEFAULT true;
CREATE INDEX social_profiles_discoverable_name_idx
  ON public.social_profiles (app_id, lower(display_name), user_id)
  WHERE discoverable = true;`,
  },
  {
    version: 8,
    name: "moderation",
    sql: `-- App-scoped reporting, immutable evidence, reversible enforcement and appeals.
CREATE TABLE public.social_moderation_reports (
  app_id text NOT NULL,
  report_id text NOT NULL,
  reporter_id text NOT NULL,
  target_user_id text NULL,
  message_id text NULL,
  reason text NOT NULL CHECK (reason IN ('harassment','spam','hate','impersonation','inappropriate_content','threats','other')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  reviewer_id text NULL,
  resolution_code text NULL CHECK (resolution_code IS NULL OR resolution_code ~ '^[a-z][a-z0-9_.-]{1,31}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, report_id),
  CHECK ((target_user_id IS NOT NULL AND message_id IS NULL) OR (target_user_id IS NULL AND message_id IS NOT NULL))
);
CREATE INDEX social_moderation_reports_queue_idx ON public.social_moderation_reports(app_id,status,created_at,report_id);
CREATE INDEX social_moderation_reports_reporter_idx ON public.social_moderation_reports(app_id,reporter_id,created_at DESC,report_id DESC);
CREATE UNIQUE INDEX social_moderation_reports_open_dedupe_idx
  ON public.social_moderation_reports(app_id,reporter_id,COALESCE(target_user_id,''),COALESCE(message_id,''))
  WHERE status IN ('open','reviewing');

CREATE TABLE public.social_moderation_evidence (
  app_id text NOT NULL,
  report_id text NOT NULL,
  message_id text NOT NULL,
  sender_id text NOT NULL,
  message_body text NOT NULL,
  message_created_at timestamptz NOT NULL,
  context_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(context_snapshot)='array'),
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,report_id),
  FOREIGN KEY (app_id,report_id) REFERENCES public.social_moderation_reports(app_id,report_id) ON DELETE RESTRICT
);
CREATE FUNCTION public.social_moderation_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'moderation evidence is immutable';
END; $$;
CREATE TRIGGER social_moderation_evidence_no_mutation
  BEFORE UPDATE OR DELETE ON public.social_moderation_evidence
  FOR EACH ROW EXECUTE FUNCTION public.social_moderation_evidence_immutable();

CREATE TABLE public.social_moderation_actions (
  app_id text NOT NULL,
  action_id text NOT NULL,
  actor_id text NOT NULL,
  target_user_id text NOT NULL,
  message_id text NULL,
  action_type text NOT NULL CHECK (action_type IN ('warn','remove_message','restrict_messaging','suspend_account','ban_account')),
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z][a-z0-9_.-]{1,31}$'),
  note text NOT NULL DEFAULT '' CHECK (char_length(note)<=500),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  revoked_at timestamptz NULL,
  revoked_by text NULL,
  revoke_reason_code text NULL,
  PRIMARY KEY (app_id,action_id),
  CHECK ((action_type IN ('restrict_messaging','suspend_account') AND expires_at IS NOT NULL)
      OR (action_type NOT IN ('restrict_messaging','suspend_account') AND expires_at IS NULL)),
  CHECK (action_type <> 'remove_message' OR message_id IS NOT NULL)
);
CREATE INDEX social_moderation_actions_target_idx ON public.social_moderation_actions(app_id,target_user_id,created_at DESC,action_id DESC);
CREATE FUNCTION public.social_moderation_action_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'moderation action history is append-only'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id OR OLD.action_id IS DISTINCT FROM NEW.action_id
    OR OLD.actor_id IS DISTINCT FROM NEW.actor_id OR OLD.target_user_id IS DISTINCT FROM NEW.target_user_id
    OR OLD.message_id IS DISTINCT FROM NEW.message_id OR OLD.action_type IS DISTINCT FROM NEW.action_type
    OR OLD.reason_code IS DISTINCT FROM NEW.reason_code OR OLD.note IS DISTINCT FROM NEW.note
    OR OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
    OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL OR NEW.revoke_reason_code IS NULL
  THEN RAISE EXCEPTION 'moderation action history is immutable except one-way revocation'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER social_moderation_actions_immutable
  BEFORE UPDATE OR DELETE ON public.social_moderation_actions
  FOR EACH ROW EXECUTE FUNCTION public.social_moderation_action_immutable();

CREATE TABLE public.social_moderation_restrictions (
  app_id text NOT NULL,
  action_id text NOT NULL,
  target_user_id text NOT NULL,
  restriction_type text NOT NULL CHECK (restriction_type IN ('messaging','account')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  revoked_at timestamptz NULL,
  PRIMARY KEY (app_id,action_id),
  FOREIGN KEY (app_id,action_id) REFERENCES public.social_moderation_actions(app_id,action_id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > starts_at)
);
CREATE INDEX social_moderation_restrictions_active_idx
  ON public.social_moderation_restrictions(app_id,target_user_id,restriction_type)
  WHERE revoked_at IS NULL;

CREATE TABLE public.social_moderation_appeals (
  app_id text NOT NULL,
  appeal_id text NOT NULL,
  action_id text NOT NULL,
  appellant_id text NOT NULL,
  statement text NOT NULL CHECK (char_length(btrim(statement)) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','upheld','overturned','withdrawn')),
  reviewer_id text NULL,
  decision_note text NULL CHECK (decision_note IS NULL OR char_length(decision_note)<=1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz NULL,
  PRIMARY KEY (app_id,appeal_id),
  FOREIGN KEY (app_id,action_id) REFERENCES public.social_moderation_actions(app_id,action_id) ON DELETE RESTRICT,
  UNIQUE (app_id,action_id,appellant_id)
);
CREATE INDEX social_moderation_appeals_queue_idx ON public.social_moderation_appeals(app_id,status,created_at,appeal_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_moderation_reports','social_moderation_evidence','social_moderation_actions','social_moderation_restrictions','social_moderation_appeals']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (current_setting(''social.app_id'',true) IS NOT NULL AND app_id=current_setting(''social.app_id'',true)) WITH CHECK (current_setting(''social.app_id'',true) IS NOT NULL AND app_id=current_setting(''social.app_id'',true))',t||'_app_isolation',t);
  END LOOP;
END $$;

ALTER TABLE public.social_messages ADD COLUMN moderation_removed_at timestamptz NULL;
ALTER TABLE public.social_messages ADD COLUMN moderation_action_id text NULL;
`,
  },
  {
    version: 9,
    name: "audit_log",
    sql: String.raw`-- App-scoped append-only audit log with per-app SHA-256 hash chains.
CREATE TABLE public.social_audit_chain_heads (
  app_id text PRIMARY KEY CHECK (length(btrim(app_id)) > 0),
  sequence bigint NOT NULL CHECK (sequence >= 0),
  last_hash char(64) NOT NULL CHECK (last_hash ~ '^[0-9a-f]{64}
]);
),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.social_audit_events (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  sequence bigint NOT NULL CHECK (sequence > 0),
  event_id text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user','admin','service','system')),
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NULL,
  outcome text NOT NULL CHECK (outcome IN ('success','denied','failure')),
  reason_code text NULL,
  correlation_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object'),
  occurred_at timestamptz NOT NULL,
  previous_hash char(64) NOT NULL CHECK (previous_hash ~ '^[0-9a-f]{64}
]);
),
  event_hash char(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}
]);
),
  PRIMARY KEY (app_id, sequence),
  UNIQUE (app_id, event_id)
);
CREATE INDEX social_audit_events_time_idx ON public.social_audit_events(app_id, occurred_at DESC, sequence DESC);
CREATE FUNCTION public.social_audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $
BEGIN RAISE EXCEPTION 'audit events are append-only'; END; $;
CREATE TRIGGER social_audit_events_no_mutation
  BEFORE UPDATE OR DELETE ON public.social_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_events_immutable();
CREATE FUNCTION public.social_audit_heads_no_delete() RETURNS trigger LANGUAGE plpgsql AS $
BEGIN RAISE EXCEPTION 'audit chain heads cannot be deleted'; END; $;
CREATE TRIGGER social_audit_heads_no_delete
  BEFORE DELETE ON public.social_audit_chain_heads
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_heads_no_delete();
ALTER TABLE public.social_audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_chain_heads_app_isolation ON public.social_audit_chain_heads
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));
ALTER TABLE public.social_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_events_app_isolation ON public.social_audit_events
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));`,
  },
]);
