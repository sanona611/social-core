-- App-scoped activity events. Visibility is evaluated against the current friendship graph.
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
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
