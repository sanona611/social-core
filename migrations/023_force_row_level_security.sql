BEGIN;

-- Table owners are subject to tenant policies as well; only superusers and
-- BYPASSRLS roles can bypass these policies. Runtime roles must not have either.
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT n.nspname AS schema_name, c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND c.relrowsecurity=true
      AND n.nspname NOT IN ('pg_catalog','information_schema')
  LOOP
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',
      target.schema_name, target.table_name);
  END LOOP;
END
$$;

COMMIT;
