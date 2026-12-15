BEGIN;

-- One profile per app-local account. Usernames are unique only inside an app.
CREATE TABLE IF NOT EXISTS social_app_profiles (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  username varchar(30),
  display_name varchar(80) NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80),
  bio varchar(500),
  avatar_url text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (app_id, app_user_id),
  CONSTRAINT social_app_profiles_account_fk
    FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_app_profiles_username_format
    CHECK (username IS NULL OR username ~ '^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$'),
  CONSTRAINT social_app_profiles_avatar_https
    CHECK (avatar_url IS NULL OR avatar_url ~ '^https://')
);

CREATE UNIQUE INDEX IF NOT EXISTS social_app_profiles_username_unique
  ON social_app_profiles(app_id, username) WHERE username IS NOT NULL;

ALTER TABLE social_app_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_app_profiles_tenant_select ON social_app_profiles
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_app_profiles_tenant_insert ON social_app_profiles
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_app_profiles_tenant_update ON social_app_profiles
  FOR UPDATE
  USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

COMMIT;
