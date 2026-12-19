BEGIN;

CREATE TABLE IF NOT EXISTS social_game_data_catalog_items (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  item_key varchar(64) NOT NULL CHECK (item_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  definition_version integer NOT NULL CHECK (definition_version > 0),
  item_mode varchar(16) NOT NULL CHECK (item_mode IN ('stackable','unique')),
  max_stack integer,
  equippable boolean NOT NULL DEFAULT false,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes)='object') CHECK (octet_length(attributes::text)<=4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,item_key,definition_version),
  CHECK ((item_mode='stackable' AND max_stack BETWEEN 1 AND 1000000 AND equippable=false) OR
         (item_mode='unique' AND max_stack IS NULL))
);
CREATE TABLE IF NOT EXISTS social_game_data_inventory_stacks (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  item_key varchar(64) NOT NULL,
  definition_version integer NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 0 AND quantity <= 1000000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,app_user_id,item_key,definition_version),
  FOREIGN KEY (app_id,app_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id,item_key,definition_version) REFERENCES social_game_data_catalog_items(app_id,item_key,definition_version) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS social_game_data_inventory_instances (
  instance_id uuid PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  item_key varchar(64) NOT NULL,
  definition_version integer NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes)='object') CHECK (octet_length(attributes::text)<=4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (app_id,app_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id,item_key,definition_version) REFERENCES social_game_data_catalog_items(app_id,item_key,definition_version) ON DELETE RESTRICT,
  UNIQUE (app_id,app_user_id,instance_id)
);
CREATE INDEX IF NOT EXISTS social_game_data_inventory_instances_owner_idx
  ON social_game_data_inventory_instances(app_id,app_user_id,item_key,created_at,instance_id);

CREATE TABLE IF NOT EXISTS social_game_data_equipped_slots (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  slot_name varchar(32) NOT NULL CHECK (slot_name ~ '^[a-z][a-z0-9_-]{0,31}
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  idempotency_key varchar(128) NOT NULL,
  operation_kind varchar(16) NOT NULL CHECK (operation_kind IN ('grant_stack','consume_stack','grant_unique')),
  request_hash char(64) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,idempotency_key)
);

CREATE OR REPLACE FUNCTION social_reject_game_data_catalog_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game data catalog definitions are immutable'; END;
$$;
DROP TRIGGER IF EXISTS social_game_data_catalog_immutable ON social_game_data_catalog_items;
CREATE TRIGGER social_game_data_catalog_immutable BEFORE UPDATE ON social_game_data_catalog_items
FOR EACH ROW EXECUTE FUNCTION social_reject_game_data_catalog_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_data_catalog_items','social_game_data_inventory_stacks','social_game_data_inventory_instances','social_game_data_inventory_operations','social_game_data_equipped_slots']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
  END LOOP;
END $$;
CREATE POLICY social_game_data_catalog_insert ON social_game_data_catalog_items FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_stack_insert ON social_game_data_inventory_stacks FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_stack_update ON social_game_data_inventory_stacks FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_instance_insert ON social_game_data_inventory_instances FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_operation_insert ON social_game_data_inventory_operations FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_operation_update ON social_game_data_inventory_operations FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_equipped_insert ON social_game_data_equipped_slots FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_equipped_update ON social_game_data_equipped_slots FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_equipped_delete ON social_game_data_equipped_slots FOR DELETE USING (app_id=social_current_app_id());

REVOKE ALL ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances,social_game_data_inventory_operations FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_data_catalog_items TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_data_inventory_stacks TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_data_inventory_instances TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_data_inventory_operations TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON social_game_data_equipped_slots TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
),
  instance_id uuid NOT NULL,
  equipped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,app_user_id,slot_name),
  UNIQUE (app_id,app_user_id,instance_id),
  FOREIGN KEY (app_id,app_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  FOREIGN KEY (app_id,app_user_id,instance_id)
    REFERENCES social_game_data_inventory_instances(app_id,app_user_id,instance_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS social_game_data_inventory_operations (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  idempotency_key varchar(128) NOT NULL,
  operation_kind varchar(16) NOT NULL CHECK (operation_kind IN ('grant_stack','consume_stack','grant_unique')),
  request_hash char(64) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,idempotency_key)
);

CREATE OR REPLACE FUNCTION social_reject_game_data_catalog_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game data catalog definitions are immutable'; END;
$$;
DROP TRIGGER IF EXISTS social_game_data_catalog_immutable ON social_game_data_catalog_items;
CREATE TRIGGER social_game_data_catalog_immutable BEFORE UPDATE ON social_game_data_catalog_items
FOR EACH ROW EXECUTE FUNCTION social_reject_game_data_catalog_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_data_catalog_items','social_game_data_inventory_stacks','social_game_data_inventory_instances','social_game_data_inventory_operations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
  END LOOP;
END $$;
CREATE POLICY social_game_data_catalog_insert ON social_game_data_catalog_items FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_stack_insert ON social_game_data_inventory_stacks FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_stack_update ON social_game_data_inventory_stacks FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_instance_insert ON social_game_data_inventory_instances FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_operation_insert ON social_game_data_inventory_operations FOR INSERT WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_data_inventory_operation_update ON social_game_data_inventory_operations FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances,social_game_data_inventory_operations FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_data_catalog_items TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_data_inventory_stacks TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_data_inventory_instances TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_data_inventory_operations TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
