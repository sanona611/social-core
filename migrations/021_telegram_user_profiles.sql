BEGIN;
CREATE TABLE IF NOT EXISTS social_telegram_user_profiles(app_id varchar(128) NOT NULL,app_user_id varchar(128) NOT NULL,telegram_username varchar(64),first_name varchar(128),last_name varchar(128),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(app_id,app_user_id),FOREIGN KEY(app_id,app_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS social_telegram_user_profiles_username_idx ON social_telegram_user_profiles(app_id,telegram_username);
ALTER TABLE social_telegram_user_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_telegram_user_profiles_tenant_select ON social_telegram_user_profiles FOR SELECT USING(app_id=social_current_app_id());
CREATE POLICY social_telegram_user_profiles_tenant_insert ON social_telegram_user_profiles FOR INSERT WITH CHECK(app_id=social_current_app_id());
CREATE POLICY social_telegram_user_profiles_tenant_update ON social_telegram_user_profiles FOR UPDATE USING(app_id=social_current_app_id()) WITH CHECK(app_id=social_current_app_id());
COMMIT;