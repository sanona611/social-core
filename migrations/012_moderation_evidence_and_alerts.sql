BEGIN;

CREATE TABLE social_moderation_report_evidence (
  report_id varchar(128) PRIMARY KEY REFERENCES social_moderation_reports(report_id) ON DELETE CASCADE,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  message_id varchar(128) NOT NULL,
  conversation_id varchar(128) NOT NULL,
  sender_id varchar(128) NOT NULL,
  message_body text NOT NULL,
  message_created_at timestamptz NOT NULL,
  context_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  captured_at timestamptz NOT NULL,
  FOREIGN KEY (app_id,sender_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE
);

CREATE INDEX social_moderation_evidence_app_report_idx
  ON social_moderation_report_evidence(app_id,report_id);

ALTER TABLE social_moderation_report_evidence ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_moderation_evidence_tenant_select ON social_moderation_report_evidence
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_moderation_evidence_tenant_insert ON social_moderation_report_evidence
  FOR INSERT WITH CHECK (app_id = social_current_app_id());

COMMIT;
