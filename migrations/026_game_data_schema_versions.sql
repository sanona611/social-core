BEGIN;

-- Immutable, application-scoped schema definitions. A new schema version is
-- inserted rather than replacing an existing version.
CREATE TABLE IF NOT EXISTS social_game_data_schema_versions (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
  collection_name varchar(64) NOT NULL
    CHECK (collection_name ~ '^[a-z][a-z0-9_-]{0,63}$'),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  schema_document jsonb NOT NULL
    CHECK (jsonb_typeof(schema_document) = 'object')
    CHECK (octet_length(schema_document::text) <= 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, collection_name, schema_version)
);

ALTER TABLE social_game_data_schema_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_game_data_schema_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY social_game_data_schema_versions_select
  ON social_game_data_schema_versions
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_game_data_schema_versions_insert
  ON social_game_data_schema_versions
  FOR INSERT WITH CHECK (app_id = social_current_app_id());

CREATE OR REPLACE FUNCTION social_reject_game_data_schema_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game data schema versions are immutable';
END;
$$;

DROP TRIGGER IF EXISTS social_game_data_schema_versions_immutable
  ON social_game_data_schema_versions;
CREATE TRIGGER social_game_data_schema_versions_immutable
  BEFORE UPDATE OR DELETE ON social_game_data_schema_versions
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_data_schema_mutation();

REVOKE ALL ON social_game_data_schema_versions FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target.role_name) THEN
      EXECUTE format(
        'GRANT SELECT, INSERT ON social_game_data_schema_versions TO %I',
        target.role_name
      );
    END IF;
  END LOOP;
END
$$;

COMMIT;
