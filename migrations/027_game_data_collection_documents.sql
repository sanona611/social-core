BEGIN;

CREATE TABLE IF NOT EXISTS social_game_data_collection_documents (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  collection_name varchar(64) NOT NULL CHECK (collection_name ~ '^[a-z][a-z0-9_-]{0,63}$'),
  document_id varchar(128) NOT NULL CHECK (document_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object')
    CHECK (octet_length(data::text) <= 16384),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, app_user_id, collection_name, document_id),
  CONSTRAINT social_game_data_collection_account_fk
    FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_game_data_collection_schema_fk
    FOREIGN KEY (app_id, collection_name, schema_version)
    REFERENCES social_game_data_schema_versions(app_id, collection_name, schema_version)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS social_game_data_collection_page_idx
  ON social_game_data_collection_documents(app_id, app_user_id, collection_name, document_id);

ALTER TABLE social_game_data_collection_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_game_data_collection_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY social_game_data_collection_select ON social_game_data_collection_documents
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_game_data_collection_insert ON social_game_data_collection_documents
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_game_data_collection_update ON social_game_data_collection_documents
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_game_data_collection_delete ON social_game_data_collection_documents
  FOR DELETE USING (app_id = social_current_app_id());

REVOKE ALL ON social_game_data_collection_documents FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target.role_name) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON social_game_data_collection_documents TO %I', target.role_name);
    END IF;
  END LOOP;
END
$$;

COMMIT;
