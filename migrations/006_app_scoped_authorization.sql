BEGIN;

CREATE TABLE IF NOT EXISTS social_app_roles (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
  role_id varchar(128) NOT NULL,
  role_name varchar(100) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, role_id),
  UNIQUE (app_id, role_name),
  CHECK (role_id ~ '^[a-z][a-z0-9._-]{1,127}$'),
  CHECK (role_name <> '')
);

CREATE TABLE IF NOT EXISTS social_role_permissions (
  app_id varchar(128) NOT NULL,
  role_id varchar(128) NOT NULL,
  permission varchar(160) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, role_id, permission),
  FOREIGN KEY (app_id, role_id) REFERENCES social_app_roles(app_id, role_id) ON DELETE CASCADE,
  CHECK (permission ~ '^[a-z][a-z0-9._:-]{1,159}$')
);

CREATE TABLE IF NOT EXISTS social_user_roles (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  role_id varchar(128) NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by varchar(256) NOT NULL,
  PRIMARY KEY (app_id, app_user_id, role_id),
  FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id, role_id)
    REFERENCES social_app_roles(app_id, role_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS social_user_roles_role_idx
  ON social_user_roles(app_id, role_id, app_user_id);

ALTER TABLE social_app_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_app_roles_tenant_select ON social_app_roles
  FOR SELECT USING (app_id = social_current_app_id());

ALTER TABLE social_role_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_role_permissions_tenant_select ON social_role_permissions
  FOR SELECT USING (app_id = social_current_app_id());

ALTER TABLE social_user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_user_roles_tenant_select ON social_user_roles
  FOR SELECT USING (app_id = social_current_app_id());

COMMIT;
