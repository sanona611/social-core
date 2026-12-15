BEGIN;

CREATE TABLE social_moderation_reports (
  report_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  reporter_id varchar(128) NOT NULL,
  target_user_id varchar(128),
  message_id varchar(128),
  reason varchar(32) NOT NULL CHECK (reason IN ('harassment','spam','hate','impersonation','inappropriate_content','threats','other')),
  description varchar(1000) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  reviewer_id varchar(128),
  resolution_code varchar(32),
  resolution_note varchar(500),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  reviewed_at timestamptz,
  CONSTRAINT social_moderation_report_target_check CHECK (
    (target_user_id IS NOT NULL AND message_id IS NULL) OR
    (target_user_id IS NULL AND message_id IS NOT NULL)
  ),
  FOREIGN KEY (app_id,reporter_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id,target_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id,reviewer_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE SET NULL
);

CREATE INDEX social_moderation_reports_queue_idx
  ON social_moderation_reports(app_id,status,created_at)
  WHERE status IN ('open','reviewing');
CREATE INDEX social_moderation_reports_reporter_idx
  ON social_moderation_reports(app_id,reporter_id,created_at DESC);
CREATE UNIQUE INDEX social_moderation_reports_dedup_idx
  ON social_moderation_reports(app_id,reporter_id,COALESCE(target_user_id,''),COALESCE(message_id,''))
  WHERE status IN ('open','reviewing');

ALTER TABLE social_moderation_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_moderation_reports_tenant_select ON social_moderation_reports
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_moderation_reports_tenant_insert ON social_moderation_reports
  FOR INSERT WITH CHECK (app_id = social_current_app_id() AND reporter_id IS NOT NULL);
CREATE POLICY social_moderation_reports_tenant_update ON social_moderation_reports
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

COMMIT;
