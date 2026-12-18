CREATE TABLE IF NOT EXISTS social_game_data_schema_versions (
  app_id text NOT NULL,
  collection_name text NOT NULL CHECK (length(collection_name) BETWEEN 1 AND 64),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  schema_document jsonb NOT NULL CHECK (jsonb_typeof(schema_document) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, collection_name, schema_version),
  FOREIGN KEY (app_id) REFERENCES social_apps(id) ON DELETE CASCADE
);

ALTER TABLE social_game_data_schema_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_game_data_schema_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY social_game_data_schema_versions_tenant_policy
  ON social_game_data_schema_versions
  USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

REVOKE ALL ON social_game_data_schema_versions FROM PUBLIC;
