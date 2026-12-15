
BEGIN;

ALTER TABLE social_conversation_members
  ADD COLUMN last_read_sequence bigint NOT NULL DEFAULT 0
  CHECK (last_read_sequence >= 0);

CREATE TABLE social_notification_preferences (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  notification_type varchar(64) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (app_id, app_user_id, notification_type),
  FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

CREATE TABLE social_notifications (
  notification_id varchar(128) PRIMARY KEY,
  notification_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  app_id varchar(128) NOT NULL,
  recipient_id varchar(128) NOT NULL,
  event_key varchar(200) NOT NULL,
  notification_type varchar(64) NOT NULL,
  title varchar(200) NOT NULL,
  body varchar(500) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  read_at timestamptz,
  CONSTRAINT social_notifications_event_unique UNIQUE (app_id, recipient_id, event_key),
  FOREIGN KEY (app_id, recipient_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

CREATE INDEX social_notifications_inbox_idx
  ON social_notifications(app_id, recipient_id, created_at DESC, notification_id);
CREATE INDEX social_notifications_unread_idx
  ON social_notifications(app_id, recipient_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE TABLE social_notification_outbox (
  event_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  event_key varchar(200) NOT NULL,
  recipient_id varchar(128) NOT NULL,
  event_type varchar(64) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  available_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  locked_until timestamptz,
  dispatched_at timestamptz,
  last_error varchar(500),
  CONSTRAINT social_notification_outbox_event_unique UNIQUE (app_id, event_key),
  FOREIGN KEY (app_id, recipient_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

CREATE INDEX social_notification_outbox_pending_idx
  ON social_notification_outbox(available_at, created_at)
  WHERE dispatched_at IS NULL;

ALTER TABLE social_notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_notification_outbox ENABLE ROW LEVEL SECURITY;

CREATE POLICY social_notification_preferences_tenant_select ON social_notification_preferences
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_notification_preferences_tenant_insert ON social_notification_preferences
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_notification_preferences_tenant_update ON social_notification_preferences
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_notifications_tenant_select ON social_notifications
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_notifications_tenant_insert ON social_notifications
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_notifications_tenant_update ON social_notifications
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_notification_outbox_tenant_select ON social_notification_outbox
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_notification_outbox_tenant_insert ON social_notification_outbox
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_notification_outbox_tenant_update ON social_notification_outbox
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

COMMIT;
