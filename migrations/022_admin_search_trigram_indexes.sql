BEGIN;

-- pg_trgm is a trusted PostgreSQL extension; the migration role needs CREATE
-- on the database (or a DBA can install the extension before this migration).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Admin search uses ILIKE '%term%' across these fields. B-tree indexes do not
-- accelerate leading-wildcard searches; trigram GIN indexes do.
CREATE INDEX IF NOT EXISTS social_app_profiles_display_name_trgm_idx
  ON social_app_profiles USING gin (display_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS social_app_profiles_username_trgm_idx
  ON social_app_profiles USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS social_telegram_user_profiles_username_trgm_idx
  ON social_telegram_user_profiles USING gin (telegram_username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS social_external_identities_telegram_subject_trgm_idx
  ON social_external_identities USING gin (subject gin_trgm_ops)
  WHERE provider = 'telegram' AND issuer = 'https://telegram.org';
CREATE INDEX IF NOT EXISTS social_messages_body_trgm_idx
  ON social_messages USING gin (body gin_trgm_ops);

COMMIT;
