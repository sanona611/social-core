BEGIN;

-- Query indexes are explicit allow-list entries tied to an immutable schema version.
CREATE TABLE IF NOT EXISTS social_game_data_collection_query_indexes (
  app_id varchar(128) NOT NULL,
  collection_name varchar(64) NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  field_name varchar(64) NOT NULL CHECK (field_name ~ '^[a-z][A-Za-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, collection_name, schema_version, field_name),
  CONSTRAINT social_game_data_query_index_schema_fk
    FOREIGN KEY (app_id, collection_name, schema_version)
    REFERENCES social_game_data_schema_versions(app_id, collection_name, schema_version)
    ON DELETE RESTRICT
);

ALTER TABLE social_game_data_collection_query_indexes ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_game_data_collection_query_indexes FORCE ROW LEVEL SECURITY;
CREATE POLICY social_game_data_query_indexes_select
  ON social_game_data_collection_query_indexes
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_game_data_query_indexes_insert
  ON social_game_data_collection_query_indexes
  FOR INSERT WITH CHECK (app_id = social_current_app_id());

CREATE OR REPLACE FUNCTION social_reject_game_data_query_index_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game data query index declarations are immutable';
END;
$$;
DROP TRIGGER IF EXISTS social_game_data_query_indexes_immutable
  ON social_game_data_collection_query_indexes;
CREATE TRIGGER social_game_data_query_indexes_immutable
  BEFORE UPDATE OR DELETE ON social_game_data_collection_query_indexes
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_data_query_index_mutation();

-- A shared GIN index supports the fixed JSONB containment predicate. The API
-- only queries fields explicitly declared in the metadata table above.
CREATE INDEX IF NOT EXISTS social_game_data_collection_documents_data_gin
  ON social_game_data_collection_documents USING GIN (data jsonb_path_ops);

REVOKE ALL ON social_game_data_collection_query_indexes FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target.role_name) THEN
      EXECUTE format(
        'GRANT SELECT, INSERT ON social_game_data_collection_query_indexes TO %I',
        target.role_name
      );
    END IF;
  END LOOP;
END
$$;

COMMIT;
