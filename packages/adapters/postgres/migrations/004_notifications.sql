-- Tenant-scoped in-app notifications.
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
